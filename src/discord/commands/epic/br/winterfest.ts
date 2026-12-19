import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, SlashCommandBuilder, StringSelectMenuBuilder, escapeMarkdown,
} from 'discord.js';
import type { ChatInputCommandInteraction } from 'discord.js';
import type { Command } from '#structures/types.ts';
import UsuarioInfo from '#models/UsuarioInfo.ts';
import AutoWinterfest, { setAutoWinterfest } from '#models/AutoWinterfest.ts';
import { buildDiscordLocalizations, getUserLanguage, translateForUser } from '#helpers/locales/index.ts';
import { getEmoji, getEmojiByShortName } from '#helpers/core/emojis.ts';
import { cosmeticTypeEmoji, cosmeticTypeEmojiComponent, emojiComponent } from '#helpers/epic/br/cosmeticTypeEmoji.ts';
import { DEFAULT_FORTNITE_AVATAR_URL, getMainAccountAuthor } from '#helpers/epic/account/avatarHandler.ts';
import { log } from '#helpers/core/logger.ts';
import { replyEpicApiError, replyEpicCredentialError, buildEpicEmbed } from '#helpers/commands/epic/epicEmbedHelper.ts';
import { refreshAccountToken } from '#helpers/epic/auth/tokenRefresh.ts';
import { loadRewardGraphCatalog } from '#helpers/epic/br/winterfest/rewardGraphCatalog.ts';
import {
  describePresents, findEventGraph, grantedLabel, isCannotPlayError, openAvailablePresents, openPresent, orderAvailable, queryAthena,
  type EventGraphState, type OpenResult, type PresentInfo,
} from '#helpers/epic/br/winterfest/winterfest.ts';
import { WINTERFEST_THUMBNAIL_URL } from '#helpers/epic/br/winterfest/winterfestDm.ts';

const PANEL_IDLE_MS = 5 * 60_000;

type Row = ActionRowBuilder<ButtonBuilder> | ActionRowBuilder<StringSelectMenuBuilder>;

const command: Command = {
  data: new SlashCommandBuilder()
    .setName('winterfest')
    .setDescription('View and open Winterfest presents')
    .setDescriptionLocalizations(buildDiscordLocalizations('winterfest.cmd.description')),
  auth: true,
  nodefer: true,
  cooldown: 5,

  async execute(interaction: ChatInputCommandInteraction) {
    await interaction.deferReply();
    const userId = interaction.user.id;
    const t = (key: string, vars?: Record<string, string>) =>
      translateForUser(userId, `winterfest.${key}`, vars, interaction.locale);
    const lang = await getUserLanguage(userId, interaction.locale);
    const ids = {
      toggle: `winterfest_toggle_${interaction.id}`,
      open: `winterfest_open_${interaction.id}`,
      openAll: `winterfest_all_${interaction.id}`,
      priority: `winterfest_priority_${interaction.id}`,
      prioritySelect: `winterfest_psel_${interaction.id}`,
      prioritySave: `winterfest_psave_${interaction.id}`,
      priorityUndo: `winterfest_pundo_${interaction.id}`,
      priorityClear: `winterfest_pclear_${interaction.id}`,
      priorityBack: `winterfest_pback_${interaction.id}`,
    };
    const panelIds = new Set(Object.values(ids));

    try {
      const user = await UsuarioInfo.findOne({ id: userId });
      if (!user) return replyEpicCredentialError(interaction, userId, 'noCuenta');
      const main = user.deviceAuths.find((account) => account.cuentaMain);
      if (!main) return replyEpicCredentialError(interaction, userId, 'noMain');
      const accountId = main.accountId;

      async function getCurrentAccount() {
        const linkedUser = await UsuarioInfo.findOne({ id: userId });
        if (!linkedUser?.deviceAuths.some((account) => account.cuentaMain && account.accountId === accountId)) {
          return null;
        }
        return (await refreshAccountToken(linkedUser, accountId)).account;
      }

      // Everything the first render needs, in parallel: the catalog answers fast (or is skipped) and the
      // author avatar is resolved once for the whole panel.
      let catalog: Awaited<ReturnType<typeof loadRewardGraphCatalog>> = null;
      let author: Awaited<ReturnType<typeof getMainAccountAuthor>> = null;
      const authorReady = getMainAccountAuthor(userId, {
        accountId, accessToken: main.accessToken, displayName: main.displayName || accountId,
      }).then((data) => { author = data; });
      const catalogReady = loadRewardGraphCatalog().then((data) => { catalog = data; });
      let active = false;
      let priority: string[] = [];
      let expired = false;
      /** Presents of the last loaded profile: the priority editor works on them without reloading. */
      let presents: PresentInfo[] = [];
      /** Order being edited in the priority view; null while the main view is shown. */
      let draft: string[] | null = null;

      async function readSettings() {
        const config = await AutoWinterfest.findOne({ discordId: userId });
        const settings = config?.accounts?.get(accountId);
        active = settings?.isActive === true;
        priority = settings?.priority ?? [];
      }

      /** Account, settings and athena profile, fetched in parallel. */
      async function loadState() {
        const [account] = await Promise.all([getCurrentAccount(), readSettings(), catalogReady]);
        if (!account) return { account: null, profile: null, error: 'auth' as const };
        try {
          return { account, profile: await queryAthena(account), error: null };
        } catch (error) {
          return { account, profile: null, error: isCannotPlayError(error) ? 'cannotPlay' as const : 'error' as const };
        }
      }

      async function send(description: string, fields: { name: string; value: string; inline: boolean }[], components: Row[]) {
        await authorReady;
        const embed = await buildEpicEmbed(userId, {
          style: 'info',
          description: description.slice(0, 4000) || undefined,
          fields,
          thumbnail: WINTERFEST_THUMBNAIL_URL,
          author: author ?? { name: main!.displayName || accountId, iconURL: DEFAULT_FORTNITE_AVATAR_URL },
          footerKey: 'brand',
        }, interaction, interaction.locale);
        return interaction.editReply({ embeds: [embed], components: expired ? [] : components });
      }

      const blank = { name: '\u200b', value: '\u200b', inline: true };

      /**
       * One inline field per present (3 per row): name on top, "> <type> <status>" below. Opened presents
       * are struck through entirely, locked ones only on the status line.
       */
      async function presentFields(state: EventGraphState) {
        const status = { claimed: await t('claimed'), available: await t('available'), locked: await t('locked') };
        const opened = getEmoji(interaction.client, 'success');
        const closed = getEmoji(interaction.client, 'error');
        const fields = presents.map((present) => {
          const name = escapeMarkdown(present.label).slice(0, 240);
          const icon = presentEmoji(present);
          if (present.status === 'claimed') return { name: `~~${name}~~`, value: `> ${icon} ${opened} ~~${status.claimed}~~`, inline: true };
          if (present.status === 'locked') {
            const progress = present.unlocksRequired ? ` ${Math.min(state.claimedNodes.length, present.unlocksRequired)}/${present.unlocksRequired}` : '';
            return { name, value: `> ${icon} ${closed} ~~${status.locked}~~${progress}`, inline: true };
          }
          return { name, value: `> ${icon} ${status.available}`, inline: true };
        });
        while (fields.length % 3) fields.push(blank);
        return fields.slice(0, 25);
      }

      /** The reward's own icon when its app emoji is synced, else the cosmetic type icon. */
      function presentEmoji(present: PresentInfo | undefined): string {
        return (present?.emoji && getEmojiByShortName(present.emoji)) || cosmeticTypeEmoji(present?.kind ?? '');
      }

      /** Select menu option for a present: reward icon, name and its bonus rewards. */
      function presentOption(present: PresentInfo) {
        const emoji = emojiComponent(presentEmoji(present)) ?? cosmeticTypeEmojiComponent(present.kind);
        return {
          label: present.label.slice(0, 100),
          value: present.nodeId,
          ...(present.extras.length ? { description: `+ ${present.extras.join(', ')}`.slice(0, 100) } : {}),
          ...(emoji ? { emoji } : {}),
        };
      }

      async function render(notice?: string) {
        draft = null;
        const loaded = await loadState();
        const state = loaded.profile ? findEventGraph(loaded.profile) : null;
        presents = state ? describePresents(state, catalog, lang) : [];
        const lines: string[] = [];
        if (notice) lines.push(notice.slice(0, 1500));
        if (loaded.error) lines.push(await t(loaded.error));
        else if (!state) lines.push(await t('noEvent'));

        let fields: { name: string; value: string; inline: boolean }[] = [];
        const keys = state?.keysAvailable ?? 0;
        if (state) {
          fields = await presentFields(state);
          const summary = [
            await t('keys', { count: String(state.keysAvailable ?? '?') }),
            await t('openedCount', { opened: String(state.claimedNodes.length), total: String(presents.length || '?') }),
          ];
          if (state.unlockEpoch && state.unlockEpoch.getTime() > Date.now()) {
            summary.push(await t('nextKey', { time: `<t:${Math.floor(state.unlockEpoch.getTime() / 1000)}:R>` }));
          }
          const icon = getEmojiByShortName('winterfest');
          lines.push(`${icon ? `${icon} ` : ''}${summary.join(' · ')}`);
        }

        const available = presents.filter((present) => present.status === 'available');
        const buttons = new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder().setCustomId(ids.openAll).setLabel(await t('openAllButton'))
            .setStyle(ButtonStyle.Primary).setDisabled(!available.length || !keys),
          new ButtonBuilder().setCustomId(ids.toggle)
            .setLabel(await t(active ? 'disableAuto' : 'enableAuto'))
            .setStyle(active ? ButtonStyle.Danger : ButtonStyle.Success),
          new ButtonBuilder().setCustomId(ids.priority).setLabel(await t('priorityButton'))
            .setStyle(ButtonStyle.Secondary).setDisabled(!presents.some((present) => present.status !== 'claimed')),
        );
        const components: Row[] = [];
        if (available.length) {
          components.push(new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
            new StringSelectMenuBuilder().setCustomId(ids.open)
              .setPlaceholder(await t(keys ? 'selectPresent' : 'selectNoKeys'))
              .setDisabled(!keys)
              .addOptions(available.slice(0, 25).map(presentOption)),
          ));
        }
        components.push(buttons);
        return send(lines.join('\n'), fields, components);
      }

      /** Priority editor: the chosen order on the embed and a multi select that appends in click order. */
      async function renderPriority(notice?: string) {
        const order = draft ?? [];
        const byNode = new Map(presents.map((present) => [present.nodeId, present]));
        const lines = [await t('priorityHelp')];
        if (notice) lines.unshift(notice);
        lines.push('');
        if (order.length) {
          order.forEach((nodeId, index) => {
            const present = byNode.get(nodeId);
            lines.push(`${index + 1}. ${presentEmoji(present)} ${escapeMarkdown(present?.label ?? nodeId)}`);
          });
        } else {
          lines.push(`-# ${await t('priorityEmpty')}`);
        }

        const chosen = new Set(order);
        const left = presents.filter((present) => present.status !== 'claimed' && !chosen.has(present.nodeId)).slice(0, 25);
        const components: Row[] = [];
        if (left.length) {
          components.push(new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
            new StringSelectMenuBuilder().setCustomId(ids.prioritySelect).setPlaceholder(await t('prioritySelect'))
              .setMinValues(1).setMaxValues(left.length)
              .addOptions(left.map(presentOption)),
          ));
        }
        components.push(new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder().setCustomId(ids.prioritySave).setLabel(await t('prioritySave')).setStyle(ButtonStyle.Success),
          new ButtonBuilder().setCustomId(ids.priorityUndo).setLabel(await t('priorityUndo'))
            .setStyle(ButtonStyle.Secondary).setDisabled(!order.length),
          new ButtonBuilder().setCustomId(ids.priorityClear).setLabel(await t('priorityClear'))
            .setStyle(ButtonStyle.Danger).setDisabled(!order.length),
          new ButtonBuilder().setCustomId(ids.priorityBack).setLabel(await t('back')).setStyle(ButtonStyle.Secondary),
        ));
        return send(lines.join('\n'), [], components);
      }

      async function rewardLine(result: OpenResult, templateId: string) {
        if (!result.ok) return t(result.errorKind ?? 'other', { code: result.errorCode ?? '' });
        const rewards = result.items.map((item) => escapeMarkdown(grantedLabel(item, catalog, templateId, lang)));
        return t('opened', { reward: rewards.join(', ') || escapeMarkdown(result.nodeId) });
      }

      const message = await render();
      const collector = message.createMessageComponentCollector({
        filter: (component) => component.user.id === userId && panelIds.has(component.customId),
        idle: PANEL_IDLE_MS,
      });
      let busy = false;

      collector.on('collect', async (component) => {
        if (busy) {
          await component.reply({ content: await t('busy'), flags: MessageFlags.Ephemeral }).catch(() => undefined);
          return;
        }
        busy = true;
        try {
          await component.deferUpdate();
          const id = component.customId;

          // Priority editor: local edits, saved only with "Save".
          if (id === ids.priority) {
            const known = new Set(presents.filter((present) => present.status !== 'claimed').map((present) => present.nodeId));
            draft = priority.filter((nodeId) => known.has(nodeId));
            await renderPriority();
            return;
          }
          if (id === ids.prioritySelect && component.isStringSelectMenu()) {
            // Values arrive in click order; picking one at a time always gives an exact order.
            draft = [...new Set([...(draft ?? []), ...component.values])];
            await renderPriority();
            return;
          }
          if (id === ids.priorityUndo) {
            draft = (draft ?? []).slice(0, -1);
            await renderPriority();
            return;
          }
          if (id === ids.priorityClear) {
            draft = [];
            await renderPriority();
            return;
          }
          if (id === ids.priorityBack) {
            await render();
            return;
          }
          if (id === ids.prioritySave) {
            if (!await getCurrentAccount()) {
              await render(await t('auth'));
              return;
            }
            const path = `accounts.${accountId}`;
            await AutoWinterfest.updateOne({ discordId: userId },
              { $set: { [`${path}.priority`]: draft ?? [], [`${path}.accountId`]: accountId } },
              { upsert: true, setDefaultsOnInsert: false });
            await render(await t('prioritySaved'));
            return;
          }

          const account = await getCurrentAccount();
          if (!account) {
            await render(await t('auth'));
            return;
          }

          if (id === ids.toggle) {
            await readSettings();
            await setAutoWinterfest(userId, accountId, !active);
            await render();
            return;
          }

          catalog = await loadRewardGraphCatalog();
          if (id === ids.openAll) {
            const run = await openAvailablePresents(account, { catalog, priority });
            const results = await Promise.all(run.opened.map((result) => rewardLine(result, run.state?.templateId ?? '')));
            await render(results.length ? results.join('\n') : await t(run.stopReason));
            return;
          }

          if (id === ids.open && component.isStringSelectMenu()) {
            const profile = await queryAthena(account);
            const state = findEventGraph(profile);
            if (!state) {
              await render(await t('noEvent'));
              return;
            }
            const selected = orderAvailable(describePresents(state, catalog, lang)).find((present) => present.nodeId === component.values[0]);
            if (!selected) {
              await render(await t('alreadyClaimed'));
              return;
            }
            const { profile: _after, ...result } = await openPresent(account, state.graphId, selected.nodeId, profile.items);
            await render(await rewardLine(result, state.templateId));
          }
        } catch (error) {
          log.commands.warn({ code: (error as { code?: string })?.code }, 'Winterfest panel action failed');
          const content = await t('error');
          const reply = component.deferred || component.replied ? component.followUp.bind(component) : component.reply.bind(component);
          await reply({ content, flags: MessageFlags.Ephemeral }).catch(() => undefined);
        } finally {
          busy = false;
        }
      });
      collector.on('end', () => {
        expired = true;
        void interaction.editReply({ components: [] }).catch(() => undefined);
      });
    } catch (error) {
      await replyEpicApiError(interaction, userId, error);
    }
  },
};

export default command;
