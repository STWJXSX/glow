import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { translate, type SupportedLanguage } from '#helpers/locales/index.ts';
import { translateStwItemName } from '#helpers/epic/stw/shop/stwShopTranslations.ts';

export interface VentureProfile {
  event: string;
  name: string;
  endsAt: number;
  theaterId?: string;
  claimedAlerts?: string[];
  xp: number | null;
  quests: Record<string, { state: string; counts: Record<string, number> }>;
}

type Reward = { TemplateId: string; Quantity: number };
type Level = { level: number; totalXp: number; major: boolean; rewards: Reward[]; statGrants?: Reward[] };
type Season = { levels: Level[]; postMaxRewards: Omit<Level, 'totalXp'>[]; postMaxXpPerLevel: number };
type Quest = {
  event: string; stage: number; chain: string; next?: string | null; nameKey: string; rewards: Reward[];
  objectives: { key: string; count: number; descriptionKey: string; uiRating: number | null }[];
};
export interface VentureCatalog {
  schemaVersion: number;
  seasons: Record<string, Season>;
  quests: Record<string, Quest>;
  locales: Record<string, Record<string, string>>;
  zones?: Record<string, { recommended: number; required: number; maximum: number }>;
  power?: { fortMultiplier: number; curve: { Keys: { Time: number; Value: number }[] } };
}

let cache: { version: string; data: VentureCatalog } | undefined;

export async function readVenturesCatalog(): Promise<VentureCatalog> {
  const path = join(process.env.GLOW_ARTIFACTS_ROOT || '/data/artifacts', 'stw', 'ventures', 'catalog.json');
  const file = await stat(path);
  const version = [path, file.ino, file.mtimeMs, file.size].join(':');
  if (cache?.version === version) return cache.data;
  const data: VentureCatalog = JSON.parse(await readFile(path, 'utf8'));
  if (data.schemaVersion !== 1 || !data.locales?.en || !data.seasons || !data.quests)
    throw new Error('Unsupported Ventures catalog');
  cache = { version, data };
  return data;
}

export function progressAt(season: Season, xp: number) {
  const { levels, postMaxRewards, postMaxXpPerLevel: step } = season;
  const last = levels[levels.length - 1];
  const base = levels.filter(l => l.totalXp <= xp).at(-1)!;
  const extra = base === last ? Math.floor((xp - last.totalXp) / step) : 0;
  const level = base.level + extra;
  const start = base.totalXp + extra * step;
  const next = levels.find(l => l.level > level) ?? {
    ...postMaxRewards[extra % postMaxRewards.length], level: level + 1, totalXp: start + step,
  };
  return {
    level, next, earned: xp - start, needed: next.totalXp - xp, span: next.totalXp - start,
    major: levels.find(l => l.level > next.level && l.major),
  };
}

export const venturesTranslator = (language: SupportedLanguage) =>
  (key: string, vars?: Record<string, string | number>) => translate('ventures.' + key, language, vars);

const chains = ['weapon', 'monster', 'mission', 'locating', 'destroy'];
const questIcons: Record<string, string> = {
  weapon: '<:c_venture_weapon_f8ddfb:1585035852143267921>',
  monster: '<:c_venture_monster_9690a0:1585035854001344714>',
  mission: '<:c_venture_mission_524167:1585035855825862717>',
  locating: '<:c_venture_locating_58fdab:1585035857990262794>',
  destroy: '<:c_venture_destroy_6cd762:1585035860125155480>',
};

export function ventureEmbed(profile: VentureProfile, catalog: VentureCatalog, lang: SupportedLanguage,
  emoji: (key: string, fallback: string) => string) {
  const season = catalog.seasons[profile.event];
  if (!season) throw new Error('Missing Ventures season');
  const t = venturesTranslator(lang);
  const number = new Intl.NumberFormat(lang, { useGrouping: true });
  const fmt = (n: number) => number.format(n);
  const pct = (n: number, total: number) => Math.floor(n * 100 / total);
  const text = (key: string) => catalog.locales[lang]?.[key] || catalog.locales.en[key];
  const quests = Object.entries(catalog.quests).filter(([, q]) => q.event === profile.event);
  const linked = quests.filter(([id]) => profile.quests[id]);
  const previous = Object.entries(profile.quests).some(([id, item]) =>
    item.state === 'Active' && catalog.quests[id] && catalog.quests[id].event !== profile.event);
  const preview = !linked.length && (previous || profile.xp === null);
  const xp = preview ? null : profile.xp;
  const xpIcon = emoji('resources_phoenixxp_reward', 'XP');
  const date = Math.floor(profile.endsAt / 1000);
  const lines = [`${emoji('world_alert', '🕒')} ${t('ends', { date: `<t:${date}:d> · <t:${date}:R>` })}`];
  const progress = xp === null ? null : progressAt(season, xp);
  if (progress && xp !== null) {
    const { level, earned, needed, span } = progress;
    lines.push(`> **${t('level', { level })}** · ${fmt(xp)} ${xpIcon}`,
      `> ${t('next')} · **${fmt(earned)}/${fmt(span)}** (${pct(earned, span)}%) · ${t('remaining', { xp: `${fmt(needed)} ${xpIcon}` })}`);
    const goal = season.levels.find(l => l.level === 50)?.totalXp;
    if (goal) lines.push(xp >= goal ? `> ✓ ${t('complete', { level: 50 })}` :
      `> ${t('goal', { xp: `**${fmt(goal - xp)}** ${xpIcon}`, level: 50 })} · ${pct(xp, goal)}%`);
  } else {
    lines.push(`> ${t(preview ? (previous ? 'previous' : 'pending') : 'unknown')}`);
  }
  function reward(r: Reward) {
    const key = r.TemplateId.split(':')[1];
    if (key === 'phoenixxp_reward') return `${xpIcon} ×${fmt(r.Quantity)}`;
    const label = key === 'campaign_event_currency' ? t('eventTickets') : translateStwItemName(r.TemplateId, lang);
    const icon = key === 'eventcurrency_scaling' ? 'stw_gold' : 'resources_' + key;
    return `${emoji(icon, '🎁')} **×${fmt(r.Quantity)}** ${label}`;
  }
  const fields: { name: string; value: string; inline?: boolean }[] = [];
  function milestone(level: Level | undefined, label: string) {
    if (!level?.rewards.length) return;
    const rows = level.rewards.map(reward);
    if (preview) rows.push(`${fmt(level.totalXp)} ${xpIcon}`);
    fields.push({
      name: `${label} · ${t('level', { level: level.level })}`,
      value: rows.map(row => `> ${row}`).join('\n'),
      inline: true,
    });
  }
  if (preview || progress) {
    milestone(progress?.next ?? season.levels.find(l => l.rewards.length), t(preview ? 'first' : 'reward'));
    milestone(progress ? progress.major : season.levels.find(l => l.major), t('major'));
  }
  const visible = (preview ? quests.filter(([, q]) => q.stage === 1) :
    linked.filter(([id]) => ['Active', 'Completed'].includes(profile.quests[id].state)))
    .sort(([, a], [, b]) => chains.indexOf(a.chain) - chains.indexOf(b.chain));
  if (preview) fields.push({ name: t('preview'), value: t('previewNote') });
  for (const [id, q] of visible) {
    const total = quests.filter(([, other]) => other.chain === q.chain).length;
    const objectives = q.objectives.map(o => {
      const current = profile.quests[id]?.counts[o.key.toLowerCase()] ?? 0;
      const count = preview ? `×${fmt(o.count)}` : `[${fmt(current)}/${fmt(o.count)}]`;
      const description = text(o.descriptionKey).replaceAll('[UIRating]', String(o.uiRating ?? ''));
      return `> **${count}** ${description}`;
    });
    fields.push({
      name: `${emoji(`venture_${q.chain}`, questIcons[q.chain] ?? '♦')} ${text(q.nameKey)} (${q.stage}/${total})`,
      value: [...objectives, '> ' + q.rewards.map(reward).join(' · ')].join('\n'),
    });
  }
  if (!visible.length) lines.push(t('none'));
  // Epic wraps the season in "Venture Zone" differently per language, so use the bare name when it is known.
  const seasonKey = 'seasons.' + profile.event.split('.').pop();
  const known = t(seasonKey);
  const name = known === 'ventures.' + seasonKey ? profile.name.replace(/^Zona de Aventura de | Venture Zone$/i, '') : known;
  return {
    title: `${emoji('ventures', '💠')} ${name}`,
    description: lines.join('\n'), fields,
  };
}
