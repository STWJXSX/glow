import {
  buildDiscordLocalizations, resolveSlashLocalization, translate, type SupportedLanguage,
} from '#helpers/locales/index.ts';
import { getStwItemTranslation } from '#helpers/epic/stw/shop/stwShopTranslations.ts';
import { fetchSlurpJson } from '#helpers/core/slurpdbApi.ts';
import type { VentureCatalog } from './ventures.ts';
import type { planRoute, Rotation } from './ventureRoute.ts';

export const routeTranslator = (language: SupportedLanguage) =>
  (key: string, vars?: Record<string, string | number>) => translate('route.' + key, language, vars);

/** The API answers in English for languages it does not render. Use the game's own mission names there. */
export function localizeMissions(map: Rotation, lang: SupportedLanguage): Rotation {
  if (!map.lang || map.lang.toLowerCase() === lang.toLowerCase()) return map;
  return { ...map, zones: map.zones.map(zone => ({ ...zone, missions: zone.missions.map(m =>
    ({ ...m, missionType: getStwItemTranslation(m.missionTypeKey, lang) ?? m.missionType })) })) };
}

const maps = new Map<string, { expires: number; pending: Promise<Rotation> }>();

/** Coalesce reads of the public map. Keep account progress out of the rotation cache. */
export function readVentureMap(lang: SupportedLanguage) {
  const now = Date.now();
  const cached = maps.get(lang);
  if (cached && cached.expires > now) return cached.pending;
  const path = '/api/v1/stw/missions?zone=Ventures&lang=' + encodeURIComponent(lang.toLowerCase());
  const pending = fetchSlurpJson<{ data: Rotation }>(path, 8000).then(({ data }) => {
    const end = Date.parse(data?.nextRefresh);
    if (data?.status !== 'ok' || !(end > Date.now()) || !data.zones?.length) throw new Error('Missing current map');
    const entry = maps.get(lang);
    if (entry?.pending === pending) entry.expires = Math.min(end, now + 300_000);
    return localizeMissions(data, lang);
  }).catch(error => {
    if (maps.get(lang)?.pending === pending) maps.delete(lang);
    throw error;
  });
  maps.set(lang, { expires: now + 30_000, pending });
  return pending;
}

type Plan = ReturnType<typeof planRoute>;

export function routeView(plan: Plan, catalog: VentureCatalog, lang: SupportedLanguage, warning: string, icon: string) {
  const t = routeTranslator(lang);
  const fmt = new Intl.NumberFormat(lang, { useGrouping: true });
  const num = (n: number) => fmt.format(n);
  const local = (key: string) => catalog.locales[lang]?.[key] || catalog.locales.en[key] || '';
  const objective = (goal: Plan['pending'][number]) => {
    const o = goal.objective;
    return `**${goal.count}/${o.count}** ${local(o.descriptionKey).replaceAll('[UIRating]', String(o.uiRating ?? ''))}`;
  };
  const tile = ({ m }: Plan['routes'][number]) =>
    t('mission', { mission: m.missionType, power: m.power }) + (m.is4Player ? ' ' + t('forFour') : '') +
    '\n> ' + t('tile', { tile: m.tileIndex });
  const [best, ...rest] = plan.routes;
  const title = `${icon} ${t('title')}`;
  const lines: string[] = [];
  if (!plan.power) {
    const slash = (name: string, key: string) => resolveSlashLocalization(name, buildDiscordLocalizations(key), lang);
    const command = `\`/${slash('route', 'route.cmd.name')} ${slash('power', 'route.cmd.power.name')}\``;
    return { title, description: `${warning} ` + t('unknownPower', { command }) };
  }
  lines.push(t(plan.estimated ? 'powerEstimated' : 'powerSet', { power: plan.power }) + ' ' +
    t('mapChanges', { time: `<t:${Math.floor(plan.expires / 1000)}:R>` }));
  if (best) {
    lines.push('', tile(best));
    if (best.bonus) lines.push('> ' + t('alertXp', { xp: num(best.bonus) }));
    if (best.questXp) lines.push('> ' + t('stageXp', { xp: num(best.questXp) }));
    if (best.totalXp && plan.progress) {
      const remaining = plan.progress.needed - best.totalXp;
      lines.push(remaining > 0
        ? t('remaining', { xp: num(remaining), level: plan.progress.next.level })
        : t('covers', { level: plan.progress.next.level }));
    }
    for (const goal of best.matches) {
      lines.push(`\n__${local(goal.quest.nameKey)}__`, `> ${objective(goal)}`);
      if (goal.chances === 1) lines.push(t('onlyOption'));
    }
    for (const next of best.next) {
      lines.push(t('next', { quest: local(next.nameKey) }));
      const o = next.objectives[0];
      if (o) lines.push('> ' + local(o.descriptionKey).replaceAll('[UIRating]', String(o.uiRating ?? '')));
    }
    if (best.optional.length) {
      lines.push('', `__${t('optional')}__`);
      for (const g of best.optional.slice(0, 4)) lines.push(`> ${objective(g)}`);
    }
    if (rest.length) {
      lines.push('', `__${t('others')}__`);
      for (const r of rest.slice(0, 2)) {
        lines.push(`> ${tile(r)}` + (r.bonus ? ' ' + t('withAlert', { xp: num(r.bonus) }) : ''));
        if (r.matches.length) lines.push(`> ${local(r.matches[0].quest.nameKey)}`);
      }
    }
  } else {
    lines.push(`${warning} ` + t('noMission'));
  }
  if (plan.blocked.length) {
    lines.push('', `__${t('blocked')}__`);
    for (const g of plan.blocked.slice(0, 3)) lines.push(`> ${objective(g)}`);
  }
  if (!plan.alertsKnown) lines.push(`${warning} ` + t('noAlerts'));
  if (!plan.pending.length) lines.push(t('noObjectives'));
  return { title, description: lines.join('\n').slice(0, 4096) };
}
