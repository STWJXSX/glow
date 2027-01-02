import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, ComponentType, MessageFlags, ModalBuilder,
  SlashCommandBuilder, TextInputBuilder, TextInputStyle, type ButtonInteraction, type ChatInputCommandInteraction,
} from 'discord.js';
import type { Command } from '#structures/types.ts';
import { buildDiscordLocalizations, getUserLanguage } from '#helpers/locales/index.ts';
import { EmojiHelper } from '#helpers/core/emojis.ts';
import { log } from '#helpers/core/logger.ts';
import UsuarioInfo from '#models/UsuarioInfo.ts';
import { refreshAccountToken, refreshMainAccountTokenForUser } from '#helpers/epic/auth/tokenRefresh.ts';
import { canUseBulkMode } from '#helpers/core/client/premium.ts';
import { buildEpicEmbed, getEpicAuthor, replyEpicCredentialError, replyWithEpicEmbed } from '#helpers/commands/epic/epicEmbedHelper.ts';
import { fetchShopCatalog } from '#helpers/epic/br/shop/remoteShopCatalog.ts';
import { formatCatalogChoiceLabel } from '#helpers/epic/br/shop/shopCatalog.ts';
import { changedShop, checkout, checkWallet, type CheckoutRequest, type CheckoutResult } from '#helpers/epic/br/checkout/checkout.ts';
import { checkoutPages, checkoutTranslator } from '#helpers/commands/br/checkout.ts';

const SESSION_MS = 12 * 60_000;
const WATCH_MS = 90_000;
const watchers = new Map<string, () => void>();

async function editBasket(button: ButtonInteraction, request: CheckoutRequest) {
  const t = checkoutTranslator(request.language);
  const id = `checkout-edit-${button.id}`;
  const field = (key: string, label: string, value: string, length: number) =>
    new ActionRowBuilder<TextInputBuilder>().addComponents(new TextInputBuilder()
      .setCustomId(key).setLabel(label).setValue(value).setRequired(false).setMaxLength(length)
      .setStyle(key === 'items' ? TextInputStyle.Paragraph : TextInputStyle.Short)
      .setPlaceholder(key === 'items' ? '#12, #35' : '0'));
  await button.showModal(new ModalBuilder().setCustomId(id).setTitle(t('edit'))
    .addComponents(
      field('items', t('field.items'), request.input, 500),
      field('reserve', t('field.reserve'), String(request.reserve), 7),
      field('extra', t('field.extra'), String(request.extra), 7),
    ));
  const submit = await button.awaitModalSubmit({
    time: 90_000, filter: i => i.user.id === request.userId && i.customId === id,
  }).catch(() => null);
  if (!submit?.isFromMessage()) return;
  const [reserve, extra] = ['reserve', 'extra'].map(key => submit.fields.getTextInputValue(key).trim() || '0');
  if (![reserve, extra].every(value => /^\d{1,7}$/.test(value))) {
    await submit.reply({ flags: MessageFlags.Ephemeral,
      content: t('wholeAmounts') });
    return;
  }
  await submit.deferUpdate();
  return { ...request, input: submit.fields.getTextInputValue('items').trim(), reserve: Number(reserve), extra: Number(extra) };
}

export async function openCheckoutPanel(
  interaction: ChatInputCommandInteraction | ButtonInteraction, accountId: string, author: Awaited<ReturnType<typeof getEpicAuthor>>,
  request: CheckoutRequest, result: CheckoutResult, bulk = false,
) {
  const { userId, language } = request;
  const t = checkoutTranslator(language);
  const emoji = new EmojiHelper(interaction.client);
  const prefix = `checkout-${interaction.id}-`;
  const until = Math.floor((Date.now() + SESSION_MS) / 1000);
  let timer: NodeJS.Timeout | undefined;
  function stop() {
    if (timer) clearInterval(timer);
    timer = undefined;
    if (watchers.get(userId) === stop) watchers.delete(userId);
  }
  let busy = false;
  let page = 0;
  let nextRead = 0;
  let failed = false;

  async function render() {
    const pages = checkoutPages(request, result, emoji);
    page = Math.max(0, Math.min(page, pages.length - 1));
    const source = (request.source === 'autobuy' ? 'AutoBuy' : t('source.' + request.source))
      + (request.input && request.source !== 'manual' ? ' + ' + t('source.manual') : '');
    const tracking = timer ? '\n\n' + t('tracking', { time: `<t:${until}:R>` }) : '';
    const footer = t('footer');
    const error = failed ? `${emoji.warning} ${t('refreshFailed')}\n` : '';
    const embed = await buildEpicEmbed(userId, {
      author, title: `Checkout (${source})`, description: error + pages[page] + tracking,
      footerText: pages.length > 1 ? `${footer} (${page + 1}/${pages.length})` : footer,
    }, interaction, language);
    embed.setTimestamp(result.checkedAt);
    const row = new ActionRowBuilder<ButtonBuilder>();
    const add = (key: string, label: string, style = ButtonStyle.Secondary, disabled = false) =>
      row.addComponents(new ButtonBuilder().setCustomId(prefix + key).setLabel(label).setStyle(style).setDisabled(disabled));
    if (pages.length > 1) {
      add('prev', '‹', ButtonStyle.Secondary, page === 0);
      add('next', '›', ButtonStyle.Secondary, page === pages.length - 1);
    }
    add('edit', t('edit'));
    add('refresh', t('recalculate'), ButtonStyle.Primary);
    if (result.funds || timer) {
      add('watch', t(timer ? 'stop' : 'track'));
    }
    return interaction.editReply({ content: null, embeds: [embed], components: [row] });
  }

  const message = await render();
  const collector = message.createMessageComponentCollector({
    componentType: ComponentType.Button, time: SESSION_MS,
    filter: b => b.user.id === userId && b.customId.startsWith(prefix),
  });

  async function reload(updated: CheckoutRequest, auto = false) {
    if (busy || collector.ended || (auto && Date.now() < nextRead)) return;
    busy = true;
    try {
      // Re-read the owner on every refresh. Never move a basket to a newly selected account.
      const user = await UsuarioInfo.findOne({ id: userId });
      if (!user?.aceptarTOS || !user.deviceAuths.some(d => d.accountId === accountId && (bulk || d.cuentaMain))
          || (bulk && !await canUseBulkMode(userId, interaction.client))) {
        collector.stop('account');
        return;
      }
      const mainAccount = bulk ? (await refreshAccountToken(user, accountId)).account
        : (await refreshMainAccountTokenForUser(user, userId)).mainAccount;
      if (!mainAccount || mainAccount.accountId !== accountId) throw new Error('Session unavailable');
      const funds = auto && result.funds ? await checkWallet(mainAccount) : undefined;
      if (auto && funds?.balance === result.funds?.balance && funds?.platform === result.funds?.platform
          && funds?.excluded === result.funds?.excluded && !await changedShop(language, result)) return;
      if (auto && !timer) return;
      const pinned = updated.input === request.input ? result.manual : undefined;
      const current = await checkout(updated, mainAccount, pinned, funds);
      if (collector.ended || (auto && !timer)) return;
      request = updated;
      result = current;
      if (!auto) page = 0;
      failed = false;
    } catch {
      failed = true;
      stop();
    } finally {
      nextRead = Date.now() + 5000;
      busy = false;
    }
    if (!collector.ended) await render();
  }

  collector.on('collect', async button => {
    try {
      const action = button.customId.slice(prefix.length);
      if ((action === 'edit' || action === 'refresh') && (busy || Date.now() < nextRead)) {
        await button.reply({ flags: MessageFlags.Ephemeral,
          content: t('waitRefresh') });
        return;
      }
      if (action === 'edit') {
        const updated = await editBasket(button, request);
        if (updated && !collector.ended) {
          if (busy) await button.followUp({ flags: MessageFlags.Ephemeral,
            content: t('calculating') });
          else await reload(updated);
        }
        return;
      }
      await button.deferUpdate();
      if (action === 'refresh') {
        await reload(request);
        return;
      }
      if (action === 'prev') page--;
      if (action === 'next') page++;
      if (action === 'watch') {
        if (timer) stop();
        else {
          // One active watcher per user, with no background polling outside the panel.
          watchers.get(userId)?.();
          watchers.set(userId, stop);
          timer = setInterval(() => {
            void reload(request, true).catch(() => collector.stop('unavailable'));
          }, WATCH_MS);
          timer.unref();
        }
      }
      await render();
    } catch {
      log.commands.warn('[checkout] Panel update failed');
    }
  });

  collector.once('end', (_, reason) => {
    stop();
    const expired = reason === 'account' ? {
      embeds: [], content: t('accountChanged'),
    } : {};
    void interaction.editReply({ ...expired, components: [] }).catch(() => {});
  });
}

const localized = (key: string) => buildDiscordLocalizations('checkout.cmd.' + key);
const text = checkoutTranslator('en');
const sourceName = (value: 'both' | 'reminder' | 'manual') => ({
  name: text('source.' + value), name_localizations: buildDiscordLocalizations('checkout.source.' + value), value,
});

const command: Command = {
  data: new SlashCommandBuilder()
    .setName('checkout')
    .setDescription(text('cmd.description')).setDescriptionLocalizations(localized('description'))
    .setDMPermission(true)
    .addStringOption(o => o.setName('items').setNameLocalizations(localized('items.name'))
      .setDescription(text('cmd.items.description')).setDescriptionLocalizations(localized('items.description'))
      .setMaxLength(500).setAutocomplete(true))
    .addStringOption(o => o.setName('source').setNameLocalizations(localized('source.name'))
      .setDescription(text('cmd.source.description')).setDescriptionLocalizations(localized('source.description'))
      .addChoices(sourceName('both'), sourceName('reminder'), { name: 'AutoBuy', value: 'autobuy' }, sourceName('manual')))
    .addIntegerOption(o => o.setName('reserve').setNameLocalizations(localized('reserve.name'))
      .setDescription(text('cmd.reserve.description')).setDescriptionLocalizations(localized('reserve.description'))
      .setMinValue(0).setMaxValue(9_999_999))
    .addIntegerOption(o => o.setName('extra').setNameLocalizations(localized('extra.name'))
      .setDescription(text('cmd.extra.description')).setDescriptionLocalizations(localized('extra.description'))
      .setMinValue(0).setMaxValue(9_999_999)),
  auth: true,
  deferEphemeral: true,
  cooldown: 5,

  async autocomplete(interaction) {
    const input = String(interaction.options.getFocused());
    const parts = input.split(/[,;\n]/);
    const query = parts.pop()!.trim().toLowerCase();
    const prefix = parts.length ? parts.join(',') + ', ' : '';
    const language = await getUserLanguage(interaction.user.id, interaction.locale);
    const catalog = await Promise.race([
      fetchShopCatalog(language),
      new Promise<null>(resolve => setTimeout(() => resolve(null), 1800)),
    ]);
    if (catalog?.date?.slice(0, 10) !== new Date().toISOString().slice(0, 10)) return interaction.respond([]);
    const choices = catalog.items
      .filter(item => item.name.toLowerCase().includes(query) || String(item.number).startsWith(query.replace(/^#/, '')))
      .map(item => ({ name: formatCatalogChoiceLabel(item), value: `${prefix}#${item.number}` }))
      .filter(c => c.value.length <= 100).slice(0, 25);
    await interaction.respond(choices);
  },

  async execute(interaction) {
    const userId = interaction.user.id;
    const language = await getUserLanguage(userId, interaction.locale);
    const user = await UsuarioInfo.findOne({ id: userId });
    const main = user?.deviceAuths.find(a => a.cuentaMain);
    if (!main) return replyEpicCredentialError(interaction, userId, user?.deviceAuths.length ? 'noMain' : 'noCuenta');
    const input = interaction.options.getString('items')?.trim() ?? '';
    const source = interaction.options.getString('source') as CheckoutRequest['source'] | null;
    const request: CheckoutRequest = {
      language, userId, input, source: source ?? (input ? 'manual' : 'both'),
      reserve: interaction.options.getInteger('reserve') ?? 0, extra: interaction.options.getInteger('extra') ?? 0,
    };
    try {
      const [result, author] = await Promise.all([checkout(request, main), getEpicAuthor(userId, main)]);
      await openCheckoutPanel(interaction, main.accountId, author, request, result);
    } catch {
      log.commands.warn('[checkout] Basket unavailable');
      await replyWithEpicEmbed(interaction, userId, {
        style: 'error', description: checkoutTranslator(language)('unavailable'),
      });
    }
  },
};

export default command;
