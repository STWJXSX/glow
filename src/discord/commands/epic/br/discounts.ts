import { setTimeout as wait } from 'node:timers/promises';
import { SlashCommandBuilder } from 'discord.js';
import type { Command } from '#structures/types.ts';
import { addBulkOptionToCommand, guardBulkMode, isBulkInteraction } from '#helpers/core/client/bulkAccess.ts';
import { replyPremiumRequired } from '#helpers/core/client/gatewayMessageHelper.ts';
import { hasPaidPremium } from '#helpers/core/client/premium.ts';
import { log } from '#helpers/core/logger.ts';
import { buildDiscordLocalizations, buildLocalizedChoices, getUserLanguage } from '#helpers/locales/index.ts';
import { getEpicAuthor, replyEpicCredentialError, replyWithEpicEmbed } from '#helpers/commands/epic/epicEmbedHelper.ts';
import { dealTranslator } from '#helpers/commands/br/discounts.ts';
import { openDealPanel, type AccountDeals } from '#helpers/commands/br/dealPanel.ts';
import { refreshAccountToken } from '#helpers/epic/auth/tokenRefresh.ts';
import { loadDealShop, scanDeals } from '#helpers/epic/br/checkout/dealShop.ts';
import type { DealFilters } from '#helpers/epic/br/checkout/deals.ts';
import { isAutomationDmEnabled } from '#helpers/epic/automation/automationNotify.ts';
import UsuarioInfo from '#models/UsuarioInfo.ts';
import ChollosAlert from '#models/ChollosAlert.ts';

const localized = (key: string) => buildDiscordLocalizations('discounts.' + key);
const text = dealTranslator('en');
const choice = (value: number, key: string) => ({
  name: text(key, { amount: value }), value,
  name_localizations: Object.fromEntries(Object.entries(localized(key))
    .map(([locale, label]) => [locale, label.replace('{amount}', String(value))])),
});
const prices = [choice(0, 'free'), ...[100, 200, 300, 500].map(value => choice(value, 'cmd.upTo'))];
// Same category names as /shop. Only the values that differ from its image filter are mapped.
const types = [
  ...[['outfit'], ['emote'], ['pickaxe'], ['backpack'], ['glider'], ['wrap'], ['shoes', 'shoe'], ['car', 'vehicle'], ['sidekick']]
    .map(([value, shop = value]) => ({
      ...buildLocalizedChoices('shop.cmd.image.options.type.choices', [{ value: shop }])[0], value,
    })),
  { name: text('cmd.jamTrack'), value: 'jamtrack', name_localizations: localized('cmd.jamTrack') },
];

const command: Command = {
  data: addBulkOptionToCommand(new SlashCommandBuilder()
    .setName('discounts').setDMPermission(true)
    .setDescription(text('cmd.description')).setDescriptionLocalizations(localized('cmd.description'))
    .addIntegerOption(o => o.setName('limit').setNameLocalizations(localized('cmd.limit.name'))
      .setDescription(text('cmd.limit.description')).setDescriptionLocalizations(localized('cmd.limit.description'))
      .addChoices(...prices))
    .addStringOption(o => o.setName('type').setNameLocalizations(buildDiscordLocalizations('shop.cmd.image.options.type.name'))
      .setDescription(text('cmd.type.description')).setDescriptionLocalizations(localized('cmd.type.description'))
      .addChoices(...types))
    .addIntegerOption(o => o.setName('alerts').setNameLocalizations(localized('cmd.alerts.name'))
      .setDescription(text('cmd.alerts.description')).setDescriptionLocalizations(localized('cmd.alerts.description'))
      .addChoices(...prices, choice(-1, 'cmd.turnOff')))),
  auth: true, deferEphemeral: true, cooldown: 5,

  async execute(interaction) {
    const { user: { id }, options, client } = interaction;
    const language = await getUserLanguage(id, interaction.locale);
    const t = dealTranslator(language);
    const bulk = isBulkInteraction(interaction);
    const alert = options.getInteger('alerts');
    const filters: DealFilters = {
      limit: options.getInteger('limit') ?? undefined, type: options.getString('type') ?? undefined,
    };
    if (bulk && alert !== null) return replyWithEpicEmbed(interaction, id, { style: 'warning', description: t('bulkAlerts') });
    if (bulk && !await guardBulkMode(interaction)) return;
    if ((filters.type || (alert !== null && alert >= 0)) && !await hasPaidPremium(id)) {
      return replyPremiumRequired(interaction, 'paid_premium_required');
    }
    const user = await UsuarioInfo.findOne({ id });
    const accounts = user?.deviceAuths.filter(a => bulk || a.cuentaMain) ?? [];
    if (!user?.aceptarTOS || !accounts.length) {
      return replyEpicCredentialError(interaction, id, user?.deviceAuths.length ? 'noMain' : 'noCuenta');
    }
    const key = 'accounts.' + accounts[0].accountId;
    if (alert === -1) {
      await ChollosAlert.updateOne({ discordId: id }, { $unset: { [key]: 1 } });
      return replyWithEpicEmbed(interaction, id, {
        style: 'success', description: t('alertsOff'),
      });
    }
    try {
      const shop = await loadDealShop(language);
      const results: AccountDeals[] = [];
      let failed = 0;
      const started = Date.now();
      for (const [i, linked] of accounts.entries()) {
        if (Date.now() - started > 120_000) { failed += accounts.length - i; break; }
        if (i) await wait(300);
        try {
          const account = bulk ? (await refreshAccountToken(user, linked.accountId)).account : linked;
          if (!account) throw new Error('Session unavailable');
          const scan = await scanDeals(shop, account, filters);
          if (bulk && !scan.deals.length) {
            if (scan.fallback) failed++;
            continue;
          }
          const author = await getEpicAuthor(id, account);
          results.push({ accountId: account.accountId, author, ...scan });
        } catch { failed++; }
      }
      if (failed === accounts.length || Date.now() >= shop.expires) throw new Error('Scan unavailable');
      if (!results.length) results.push({ accountId: '', author: null, deals: [] });
      let notice: string | undefined;
      if (bulk) {
        notice = t('accountsChecked', { done: accounts.length - failed, total: accounts.length });
      }
      if (alert !== null) {
        const seen = results[0].deals.filter(d => d.price <= alert).map(d => ({ id: d.offer.id, price: d.price }));
        await ChollosAlert.updateOne({ discordId: id }, { $set: { [key]: {
          accountId: accounts[0].accountId, isActive: true, limit: alert,
          cosmeticType: filters.type, seen, checkedAt: new Date(),
        } } }, { upsert: true });
        notice = alert === 0 ? t('alertsFree') : t('alertsOn', { amount: alert });
        if (!await isAutomationDmEnabled(id, 'reminder')) notice += '\n' + t('enableDm');
      }
      for (const result of results) {
        result.notice = notice;
        if (filters.limit != null || filters.type) result.empty = t('emptyFilters');
      }
      await openDealPanel(interaction, shop, results, bulk);
    } catch {
      log.commands.warn('[discounts] Shop or profile unavailable');
      await replyWithEpicEmbed(interaction, id, { style: 'error', description: t('unavailable') });
    }
  },
};

export default command;
