/**
 * /dashboard: shared types and one-shot state loader.
 *
 * Every automation model is read once in parallel (lean) so the panel can show
 * status + a short config summary per system without 18 sequential queries.
 */

import type { AutoconfigPanelKey } from '#helpers/epic/automation/autoconfigStatus.ts';
import type { IRecycleCategoryConfig } from '#models/AutoRecycle.ts';
import type { IAccountKick } from '#models/AutoKick.ts';
import AutoKick from '#models/AutoKick.ts';
import AutoSAC from '#models/AutoSAC.ts';
import AutoDaily from '#models/AutoDaily.ts';
import StatusFortnite from '#models/StatusFortnite.ts';
import AutoExpediciones, { expeditionPreferences, type ExpeditionStrategy } from '#models/AutoExpediciones.ts';
import AutoSecuritySystem from '#models/AutoSecuritySystem.ts';
import AutoBuyFreeItems from '#models/AutoBuyFreeItems.ts';
import AutoBuySelectedItems from '#models/AutoBuySelectedItems.ts';
import Reminder from '#models/Reminder.ts';
import AutoReroll from '#models/AutoReroll.ts';
import AutoAcceptFriends from '#models/AutoAcceptFriends.ts';
import RecycleBackpack, { type BackpackSettings } from '#models/RecycleBackpack.ts';
import AutoRecycle from '#models/AutoRecycle.ts';
import AutoBuySTW from '#models/AutoBuySTW.ts';
import AutoLoadout from '#models/AutoLoadout.ts';
import AutoSurvivors from '#models/AutoSurvivors.ts';
import AutoFreeLlamas from '#models/AutoFreeLlamas.ts';
import AutoWinterfest from '#models/AutoWinterfest.ts';
import AutoFreeGames from '#models/AutoFreeGames.ts';
import AutoBattlePass, { autoBattlePassConfig, type AutoBattlePassConfig } from '#models/AutoBattlePass.ts';
import AutoFriendAlerts from '#models/AutoFriendAlerts.ts';
import { log } from '#helpers/core/logger.ts';

export type SystemKey = AutoconfigPanelKey;

export const PANEL_SECTIONS = {
  stwMissions: ['autodaily', 'autoreroll', 'autoexpediciones', 'autokick'],
  stwInventory: ['autoloadout', 'autosurvivors', 'autorecycle', 'recyclebackpack', 'autobuystw', 'autofreellamas'],
  brShop: ['autobuyfreeitems', 'autobuyselected', 'reminder', 'autosac', 'autowinterfest', 'autobattlepass'],
  accountSocial: ['status', 'autosecurity', 'autoacceptfriends', 'autofriendalerts', 'autofreegames'],
} satisfies Record<string, SystemKey[]>;

export type SectionKey = keyof typeof PANEL_SECTIONS;
export const SECTION_KEYS = Object.keys(PANEL_SECTIONS) as SectionKey[];

export function sectionOf(system: SystemKey): SectionKey {
  return SECTION_KEYS.find((s) => (PANEL_SECTIONS[s] as SystemKey[]).includes(system)) ?? 'stwMissions';
}

/** Systems with a config page inside the dashboard. */
export const CONFIGURABLE_SYSTEMS: ReadonlySet<SystemKey> = new Set<SystemKey>([
  'autoexpediciones', 'autorecycle', 'recyclebackpack', 'autobuystw', 'autosac', 'status', 'autokick',
  'autoreroll', 'reminder', 'autobuyselected', 'autofriendalerts', 'autoloadout', 'autosurvivors',
  'autobattlepass',
]);

/** Activation needs a choice first: "activate" opens the config page, picking saves + activates. */
export const WIZARD_SYSTEMS: ReadonlySet<SystemKey> = new Set<SystemKey>(['autoexpediciones', 'autorecycle', 'autobuystw']);

/** List-based systems: after activating with an empty list, jump to the config page. */
export const LIST_SYSTEMS: ReadonlySet<SystemKey> = new Set<SystemKey>([
  'reminder', 'autobuyselected', 'autoreroll', 'autofriendalerts', 'autoloadout', 'autosurvivors',
]);

export const RECYCLE_CATEGORIES = ['schematics', 'heroes', 'survivors', 'defenders'] as const;
export type RecycleCategory = typeof RECYCLE_CATEGORIES[number];
export const RECYCLE_RARITIES = ['c', 'uc', 'r', 'vr', 'sr'] as const;

export interface WatchedFriend {
  accountId: string;
  displayName: string;
  notifyOnline: boolean;
  notifyOffline: boolean;
}

export interface ReminderItem {
  cosmeticId: string;
  cosmeticName: string;
  cosmeticType: string;
}

export interface DashState {
  active: Record<SystemKey, boolean>;
  sacCode: string | null;
  status: { mensaje: string; plataforma: string; presenceMode: string } | null;
  expTypes: string[];
  expPreferences: { minSuccessPct: number; strategy: ExpeditionStrategy };
  battlePass: AutoBattlePassConfig;
  backpack: BackpackSettings | null;
  recycle: Record<RecycleCategory, IRecycleCategoryConfig> | null;
  stwItems: string[];
  kick: IAccountKick | null;
  rerollQuests: string[];
  reminderItems: ReminderItem[];
  watchedIds: string[];
  friends: WatchedFriend[];
  loadouts: Record<string, { commanderDisplayName: string; loadoutIndex: number; loadoutGUID: string }>;
  survivorPresets: string[];
  survivorMappings: Record<string, string>;
}

type Lean = Record<string, any> | null;

function entry(doc: Lean, accountId: string): Record<string, any> | null {
  const accounts = doc?.accounts;
  if (!accounts) return null;
  if (accounts instanceof Map) return accounts.get(accountId) ?? null;
  return accounts[accountId] ?? null;
}

function mapRecord<T>(value: Map<string, T> | Record<string, T> | undefined): Record<string, T> {
  return value instanceof Map ? Object.fromEntries(value) : value ?? {};
}

export async function loadDashState(discordId: string, accountId: string): Promise<DashState> {
  const byUser = { discordId };
  const safe = <T>(p: Promise<T>): Promise<T | null> =>
    p.catch((err: any) => {
      log.commands.warn({ error: err?.message }, '[DASHBOARD] state read failed');
      return null;
    });

  const [
    kick, sac, daily, statusFn, exp, sec, freeItems, selected, reminder, reroll,
    acceptFriends, recycle, buyStw, loadout, survivors, llamas, winterfest, friendAlerts, backpack, freeGames, battlePass,
  ] = await Promise.all([
    safe(AutoKick.findOne(byUser).lean()),
    safe(AutoSAC.findOne(byUser).lean()),
    safe(AutoDaily.findOne(byUser).lean()),
    safe(StatusFortnite.findOne({ discordId, accountId }).lean()),
    safe(AutoExpediciones.findOne(byUser).lean()),
    safe(AutoSecuritySystem.findOne(byUser).lean()),
    safe(AutoBuyFreeItems.findOne(byUser).lean()),
    safe(AutoBuySelectedItems.findOne(byUser).lean()),
    safe(Reminder.findOne(byUser).lean()),
    safe(AutoReroll.findOne(byUser).lean()),
    safe(AutoAcceptFriends.findOne(byUser).lean()),
    safe(AutoRecycle.findOne(byUser).lean()),
    safe(AutoBuySTW.findOne(byUser).lean()),
    safe(AutoLoadout.findOne(byUser).lean()),
    safe(AutoSurvivors.findOne(byUser).lean()),
    safe(AutoFreeLlamas.findOne(byUser).lean()),
    safe(AutoWinterfest.findOne(byUser).lean()),
    safe(AutoFriendAlerts.findOne(byUser).lean()),
    safe(RecycleBackpack.findOne(byUser).lean()),
    safe(AutoFreeGames.findOne(byUser).lean()),
    safe(AutoBattlePass.findOne(byUser).lean()),
  ]) as Lean[];

  const e = {
    kick: entry(kick, accountId),
    sac: entry(sac, accountId),
    daily: entry(daily, accountId),
    exp: entry(exp, accountId),
    sec: entry(sec, accountId),
    freeItems: entry(freeItems, accountId),
    selected: entry(selected, accountId),
    reminder: entry(reminder, accountId),
    reroll: entry(reroll, accountId),
    acceptFriends: entry(acceptFriends, accountId),
    recycle: entry(recycle, accountId),
    buyStw: entry(buyStw, accountId),
    loadout: entry(loadout, accountId),
    survivors: entry(survivors, accountId),
    llamas: entry(llamas, accountId),
    winterfest: entry(winterfest, accountId),
    friendAlerts: entry(friendAlerts, accountId),
    freeGames: entry(freeGames, accountId),
    battlePass: entry(battlePass, accountId),
  };

  const on = (x: Record<string, any> | null) => Boolean(x?.isActive);

  const active: Record<SystemKey, boolean> = {
    autokick: on(e.kick),
    autosac: on(e.sac),
    autodaily: on(e.daily),
    status: Boolean(statusFn?.activo),
    autoexpediciones: on(e.exp),
    autosecurity: on(e.sec),
    autobuyfreeitems: on(e.freeItems),
    autobuyselected: on(e.selected),
    reminder: on(e.reminder),
    autoreroll: on(e.reroll),
    autoacceptfriends: on(e.acceptFriends),
    autorecycle: on(e.recycle),
    recyclebackpack: on(entry(backpack, accountId)),
    autobuystw: on(e.buyStw),
    autoloadout: on(e.loadout),
    autosurvivors: on(e.survivors),
    autofreellamas: on(e.llamas),
    autowinterfest: on(e.winterfest),
    autofriendalerts: on(e.friendAlerts),
    autofreegames: on(e.freeGames),
    autobattlepass: on(e.battlePass),
  };

  const disabled: IRecycleCategoryConfig = { enabled: false, rarities: [], duplicatesOnly: false };
  const recycleCfg = e.recycle
    ? Object.fromEntries(RECYCLE_CATEGORIES.map((c) => {
        const cfg = e.recycle![c];
        return [c, cfg ? {
          enabled: Boolean(cfg.enabled),
          rarities: [...(cfg.rarities ?? [])],
          duplicatesOnly: Boolean(cfg.duplicatesOnly),
        } : { ...disabled }];
      })) as Record<RecycleCategory, IRecycleCategoryConfig>
    : null;

  return {
    active,
    sacCode: e.sac?.sacToSet ?? null,
    status: statusFn
      ? { mensaje: statusFn.mensaje ?? '', plataforma: statusFn.plataforma ?? 'WIN', presenceMode: statusFn.presenceMode ?? 'online' }
      : null,
    expTypes: [...(e.exp?.rewardTypes ?? [])],
    expPreferences: expeditionPreferences(e.exp),
    battlePass: autoBattlePassConfig(e.battlePass),
    recycle: recycleCfg,
    backpack: entry(backpack, accountId) as BackpackSettings | null,
    stwItems: [...(e.buyStw?.selectedItems ?? [])],
    kick: (e.kick as IAccountKick | null) ?? null,
    rerollQuests: [...(e.reroll?.unwantedQuests ?? [])],
    reminderItems: (e.reminder?.watchedItems ?? []).map((w: any) => ({
      cosmeticId: w.cosmeticId,
      cosmeticName: w.cosmeticName,
      cosmeticType: w.cosmeticType,
    })),
    watchedIds: [...(e.selected?.watchedCosmeticIds ?? [])],
    friends: (e.friendAlerts?.friends ?? []).map((f: any) => ({
      accountId: f.accountId,
      displayName: f.displayName,
      notifyOnline: f.notifyOnline !== false,
      notifyOffline: f.notifyOffline !== false,
    })),
    loadouts: mapRecord(e.loadout?.loadouts),
    survivorPresets: Object.keys(mapRecord(e.survivors?.presets)),
    survivorMappings: mapRecord(e.survivors?.missionMappings),
  };
}
