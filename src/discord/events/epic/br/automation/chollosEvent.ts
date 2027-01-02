import cron from 'node-cron';
import { setTimeout as wait } from 'node:timers/promises';
import type { BotEvent, ExtendedClient } from '#structures/types.ts';
import { hasPaidPremium } from '#helpers/core/client/premium.ts';
import { isBlocked } from '#helpers/core/client/blacklistGate.ts';
import { buildGlowhavenLinkRow } from '#helpers/core/glowhavenLinks.ts';
import { log } from '#helpers/core/logger.ts';
import { getUserLanguage } from '#helpers/locales/index.ts';
import { getEpicAuthor } from '#helpers/commands/epic/epicEmbedHelper.ts';
import { dealPayload, dealTranslator, PER_PAGE } from '#helpers/commands/br/discounts.ts';
import { isAutomationDmEnabled, sendAutomationUserDm } from '#helpers/epic/automation/automationNotify.ts';
import { shouldProcessAutomationAccount } from '#helpers/epic/automation/accountSuspensionSchema.ts';
import { refreshAccountToken } from '#helpers/epic/auth/tokenRefresh.ts';
import { loadDealShop, scanDeals } from '#helpers/epic/br/checkout/dealShop.ts';
import { newDeals } from '#helpers/epic/br/checkout/deals.ts';
import ChollosAlert, { type DealSubscription } from '#models/ChollosAlert.ts';
import AutoBuyFreeItems from '#models/AutoBuyFreeItems.ts';
import Reminder from '#models/Reminder.ts';
import UsuarioInfo from '#models/UsuarioInfo.ts';

async function checkAccount(client: ExtendedClient, discordId: string, entry: DealSubscription, watched: Set<string>) {
  const { accountId, checkedAt, limit, cosmeticType } = entry;
  const user = await UsuarioInfo.findOne({ id: discordId });
  if (!user?.aceptarTOS || !user.deviceAuths.some(a => a.accountId === accountId)
    || !shouldProcessAutomationAccount(user, accountId, entry)) return;
  const lang = await getUserLanguage(discordId);
  const shop = await loadDealShop(lang);
  const { account } = await refreshAccountToken(user, accountId);
  if (!account) return;
  const scan = await scanDeals(shop, account, { limit, type: cosmeticType });
  // An unavailable catalog must not clear the price history or trigger a speculative DM.
  if (scan.fallback) throw new Error('Epic catalog unavailable');
  const autoFree = await AutoBuyFreeItems.findOne({ discordId });
  const { notify, current } = newDeals(scan.deals, entry.seen, watched,
    autoFree?.accounts.get(accountId)?.isActive === true);
  let payload;
  if (notify.length) {
    const author = await getEpicAuthor(discordId, account);
    const more = notify.length - PER_PAGE;
    const notice = more > 0 ? dealTranslator(lang)('moreDeals', { count: more }) : undefined;
    payload = await dealPayload(client, discordId, shop, {
      author, deals: notify.slice(0, PER_PAGE), alert: true, notice,
    });
  }
  if (Date.now() >= shop.expires) return;
  // Claim once across processes. Unlinking, disabling, or replacing the rule cancels a pending DM.
  const path = 'accounts.' + accountId;
  const stamp = new Date();
  const updated = await ChollosAlert.updateOne({
    discordId, [path + '.checkedAt']: checkedAt, [path + '.isActive']: true,
  }, { $set: { [path + '.seen']: current, [path + '.checkedAt']: stamp } });
  if (!payload || !updated.modifiedCount) return;
  try {
    await sendAutomationUserDm(client, discordId, {
      ...payload, components: [buildGlowhavenLinkRow('shop', lang)],
    }, 'reminder');
  } catch (error) {
    await ChollosAlert.updateOne({ discordId, [path + '.checkedAt']: stamp },
      { $set: { [path + '.seen']: entry.seen, [path + '.checkedAt']: checkedAt } });
    throw error;
  }
}

let running = false;
let lastReset = 0;
const pendingReminders = new Map<string, Set<string>>();

export async function runDealAlerts(client: ExtendedClient) {
  if (running) return;
  running = true;
  try {
    const now = Date.now();
    const reset = now - now % 86_400_000;
    if (reset !== lastReset) {
      pendingReminders.clear();
      lastReset = reset;
    }
    const pending = new Map<string, DealSubscription[]>();
    for await (const doc of ChollosAlert.find({ accounts: { $ne: {} } }).cursor()) {
      const due = [...doc.accounts.values()].filter(a => a.isActive && a.checkedAt.getTime() < reset);
      if (due.length) pending.set(doc.discordId, due);
    }
    if (!pending.size) return;
    // Snapshot before the 00:10 reminder sweep removes the items it notifies.
    const lists = await Reminder.find({ discordId: { $in: [...pending.keys()] } });
    const reminders = new Map(lists.map(doc => [doc.discordId, doc.accounts]));
    for (const [id, entries] of pending) {
      if (!await hasPaidPremium(id) || await isBlocked(id) || !await isAutomationDmEnabled(id, 'reminder')) continue;
      for (const entry of entries) {
        const reminder = reminders.get(id)?.get(entry.accountId);
        const key = id + ':' + entry.accountId;
        const watched = pendingReminders.get(key) ?? new Set<string>();
        if (reminder?.isActive) {
          for (const w of reminder.watchedItems) watched.add(w.cosmeticId.toLowerCase());
        }
        try {
          await checkAccount(client, id, entry, watched);
          pendingReminders.delete(key);
        } catch {
          // A later retry runs after regular reminders have already left the watchlist.
          if (watched.size) pendingReminders.set(key, watched);
          log.epic.warn('[discounts] Could not process a deal subscription');
        }
        await wait(400);
      }
    }
  } catch {
    log.epic.warn('[discounts] Could not load deal subscriptions');
  } finally { running = false; }
}

let task: ReturnType<typeof cron.schedule> | undefined;
const event: BotEvent<'clientReady'> = {
  name: 'clientReady', once: true,
  async execute(client) {
    task?.stop();
    // The second and third passes only scan rules without a successful UTC-day check.
    task = cron.schedule('7,22,52 0 * * *', () => void runDealAlerts(client), { timezone: 'UTC' });
    if (Date.now() % 86_400_000 >= 7 * 60_000) void runDealAlerts(client);
  },
};

export default event;
