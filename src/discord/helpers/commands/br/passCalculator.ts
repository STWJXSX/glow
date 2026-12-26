import type { AutocompleteInteraction, ChatInputCommandInteraction, SlashCommandSubcommandBuilder } from 'discord.js';
import UsuarioInfo from '#models/UsuarioInfo.ts';
import {
  buildDiscordLocalizations, getUserLanguage, resolveSlashLocalization, translate, type SupportedLanguage,
} from '#helpers/locales/index.ts';
import { getEmoji } from '#helpers/core/emojis.ts';
import { ensureSlurpCatalog, getSlurpLocalizedName } from '#helpers/core/slurpdbApi.ts';
import { replyEpicCredentialError, replyWithEpicEmbed } from '#helpers/commands/epic/epicEmbedHelper.ts';
import { fetchStwWeeklyXp } from '#helpers/commands/epic/profile/xpProfileHelpers.ts';
import { composeMCP } from '#helpers/epic/utils/mcp.ts';
import { loadSeasonPassCatalog } from '#helpers/epic/br/seasonPasses/seasonPassCatalog.ts';
import { catalogCosmetic, cosmeticNameByEnglish, variantName } from '#helpers/epic/br/seasonPasses/seasonPassRewardMedia.ts';
import { fetchPassDates, passWindow, type PassDates } from '#helpers/epic/br/seasonPasses/passDates.ts';
import {
  levelPlan, passBudget, passTargets, planReward, type LevelGoal, type PassTarget,
} from '#helpers/epic/br/seasonPasses/seasonPassCalculator.ts';

const cmd = 'passCalculator.cmd.';
const slots = ['reward', 'second', 'third'] as const;

export const calculatorTranslator = (language: SupportedLanguage) =>
  (key: string, vars?: Record<string, string | number>) => translate('passCalculator.' + key, language, vars);

const rewardDescriptions = (n: number) => Object.fromEntries(
  Object.entries(buildDiscordLocalizations(cmd + 'rewardDescription')).map(([code, text]) => [code, text.replace('{n}', String(n))]));

export function calculatorCommand(sub: SlashCommandSubcommandBuilder) {
  sub.setName('calculator').setNameLocalizations(buildDiscordLocalizations(cmd + 'name'))
    .setDescription('Plan your pass rewards, XP and playtime')
    .setDescriptionLocalizations(buildDiscordLocalizations(cmd + 'description'))
    .addIntegerOption(o => o.setName('level').setNameLocalizations(buildDiscordLocalizations(cmd + 'level.name'))
      .setDescription('Target Battle Pass level')
      .setDescriptionLocalizations(buildDiscordLocalizations(cmd + 'level.description'))
      .setMinValue(1).setMaxValue(1000));
  for (const [i, key] of slots.entries()) {
    sub.addStringOption(o => o.setName(key).setNameLocalizations(buildDiscordLocalizations(cmd + key + '.name'))
      .setDescription(`Pass reward ${i + 1}`).setDescriptionLocalizations(rewardDescriptions(i + 1))
      .setAutocomplete(true).setMaxLength(100));
  }
  return sub
    .addIntegerOption(o => o.setName('days').setNameLocalizations(buildDiscordLocalizations(cmd + 'days.name'))
      .setDescription('Your own deadline in days, e.g. remaining Crew access')
      .setDescriptionLocalizations(buildDiscordLocalizations(cmd + 'days.description'))
      .setMinValue(1).setMaxValue(365))
    .addIntegerOption(o => o.setName('xp_hour').setNameLocalizations(buildDiscordLocalizations(cmd + 'xpHour.name'))
      .setDescription('XP you normally earn per hour, for a time estimate')
      .setDescriptionLocalizations(buildDiscordLocalizations(cmd + 'xpHour.description'))
      .setMinValue(1).setMaxValue(10_000_000));
}

const normalize = (s: string) => s.normalize('NFD').replace(/\p{Diacritic}/gu, '').trim().toLowerCase();
const rewardName = (t: PassTarget, language: SupportedLanguage) => {
  const { templateId, name, quantity, offerId } = t.reward;
  if (/^\?+$/.test(name ?? '')) return calculatorTranslator(language)('hidden', { n: t.page.rewards.indexOf(t.reward) + 1 });
  if (templateId?.toLowerCase() === 'currency:mtxgiveaway') {
    return translate('discounts.amount', language, { amount: quantity || '' }).trim();
  }
  const item = catalogCosmetic(templateId);
  return (item && getSlurpLocalizedName(item, language)) || variantName(templateId, name, language) ||
    name || templateId?.split(':').pop() || offerId;
};

export function rewardChoices(targets: PassTarget[], query: string, lang: SupportedLanguage, exclude: Set<string>) {
  const words = normalize(query).split(/\s+/);
  return targets.flatMap(t => {
    const { reward, pass, category, page } = t;
    if (exclude.has(reward.offerId) || reward.offerId.length > 100) return [];
    const label = translate(`battlepass.kinds.${pass.kind}`, lang);
    // Battle Pass pages are named after their outfit, so the catalog has the official translation.
    const title = category.title === pass.name ? null : cosmeticNameByEnglish(category.title, 'outfit', lang) ?? category.title;
    const name = [rewardName(t, lang), title, label, 'P' + (page.index + 1)]
      .filter(Boolean).join(' / ');
    const search = normalize(name + ' ' + (reward.name ?? '') + ' ' + category.title + ' ' + pass.name);
    return words.every(w => search.includes(w)) ? [{ name: name.slice(0, 100), value: reward.offerId }] : [];
  }).slice(0, 25);
}

export async function autocompleteReward(interaction: AutocompleteInteraction) {
  const focus = interaction.options.getFocused(true);
  const exclude = new Set(slots.flatMap(slot => slot !== focus.name ? [interaction.options.getString(slot) ?? ''] : []));
  const options = Promise.all([loadSeasonPassCatalog(), getUserLanguage(interaction.user.id, interaction.locale)])
    .then(([c, lang]) => rewardChoices(passTargets(c), String(focus.value), lang, exclude)).catch(() => []);
  // Warm the cosmetic translation cache without delaying autocomplete on a cold start.
  void ensureSlurpCatalog().catch(() => undefined);
  const timeout = new Promise<[]>(resolve => setTimeout(() => resolve([]), 1900).unref());
  await interaction.respond(await Promise.race([options, timeout]));
}

interface Calculation {
  current: number;
  xp: number;
  level?: number;
  rate?: number;
  days?: number;
  targets: PassTarget[];
  items: Parameters<typeof planReward>[1];
  dates: PassDates;
  weekly: Awaited<ReturnType<typeof fetchStwWeeklyXp>>;
}

export function calculatorEmbed(input: Calculation, lang: SupportedLanguage, warning: string, now: number, vbucks = '') {
  const { current, xp, targets, items, dates, days, weekly } = input;
  const pace = input.rate ? undefined : weekly.pace;
  const rate = input.rate ?? pace?.xpHour;
  const t = calculatorTranslator(lang);
  const number = new Intl.NumberFormat(lang, { useGrouping: true });
  const fmt = (n: number) => number.format(n);
  const when = (ms: number) => `<t:${Math.floor(ms / 1000)}:f>`;
  const unit = (value: number, name: 'hour' | 'minute') =>
    new Intl.NumberFormat(lang, { style: 'unit', unit: name, unitDisplay: 'short', useGrouping: true }).format(value);
  const duration = (m: number) => [m >= 60 && unit(Math.floor(m / 60), 'hour'), m % 60 && unit(m % 60, 'minute')].filter(Boolean).join(' ');
  const cap = days ? now + days * 86_400_000 : undefined;
  const goals = targets.map(t => planReward(t, items, targets));
  const included: typeof goals = [];
  const levels: LevelGoal[] = [];
  const details: string[] = [];
  const targetLevel = input.level ?? (targets.length ? undefined : current < 100 ? 100 : current < 200 ? 200 : current + 1);
  const battle = passWindow(dates, 'battle', [], cap);
  if (targetLevel) levels.push({ level: targetLevel, deadline: battle.deadline });

  for (const goal of goals) {
    const pass = goal.target.pass;
    const label = translate(`battlepass.kinds.${pass.kind}`, lang);
    const icon = goal.target.reward.templateId?.toLowerCase() === 'currency:mtxgiveaway' && vbucks ? vbucks + ' ' : '';
    details.push(`\n${icon}__${rewardName(goal.target, lang)}__ (${label})`);
    if (goal.state !== 'pending') {
      details.push('> ' + t(goal.state === 'claimed' ? 'claimed' : 'inactive'));
      continue;
    }
    const w = passWindow(dates, pass.kind, goal.events, cap);
    if (w.blocked) {
      details.push(`> ${warning} ` + t('blocked'));
      continue;
    }
    included.push(goal);
    if (goal.level) {
      const deadline = Math.min(w.deadline ?? Infinity, dates.ends.battle ?? Infinity);
      levels.push({ level: goal.level, deadline: Number.isFinite(deadline) ? deadline : undefined });
      details.push('> ' + t('minLevel', { level: goal.level }));
    }
    if (goal.offers.size > 1) details.push('> ' + t('prerequisites', { count: goal.offers.size - 1 }));
    if (goal.needsPremium) details.push(`> ${warning} ` + t('premium'));
    if (w.start > now) details.push('> ' + t('opens', { date: when(w.start) }));
    details.push('> ' + (w.deadline ? t('until', { date: when(w.deadline) }) : t('noEnd')));
    if (goal.unverified || w.unknown) details.push(`> ${warning} ` + t('unverified'));
  }

  const plan = levelPlan(current, xp, levels, now, rate);
  const goalLevel = Math.max(current, ...levels.map(g => g.level));
  const lastDay = plan.limiting?.deadline !== undefined && plan.limiting.deadline - now < 86_400_000;
  const lines = [t('current', { level: current })];
  if (plan.needed) {
    lines.push(t('needed', { xp: fmt(plan.needed), level: goalLevel }));
    if (plan.limiting?.deadline) {
      const date = when(plan.limiting.deadline);
      lines.push(lastDay ? t('by', { xp: fmt(plan.limiting.needed), date })
        : t('daily', { xp: fmt(plan.daily), level: plan.limiting.level, date }));
    } else lines.push(t('enterDays'));
    if (plan.minutes && rate) {
      if (pace) lines.push(t('pace', { count: pace.samples }));
      lines.push(t('total', { rate: fmt(rate), time: duration(plan.minutes) }));
      if (plan.dailyMinutes && plan.dailyMinutes > 1440) lines.push(`${warning} ` + t('tooSlow'));
      else if (plan.dailyMinutes && !lastDay) lines.push(t('perDay', { time: duration(plan.dailyMinutes) }));
    } else {
      const option = resolveSlashLocalization('xp_hour', buildDiscordLocalizations(cmd + 'xpHour.name'), lang);
      lines.push(t('addPace', { option: `\`${option}\`` }));
    }
    if (weekly.weeklyXp !== null) {
      const remaining = Math.max(0, weekly.weeklyMax - weekly.weeklyXp);
      lines.push(t(weekly.estimatedCap ? 'weeklyEstimated' : 'weekly', { xp: fmt(remaining) }));
      if (pace && remaining) {
        const count = Math.ceil(Math.min(remaining, plan.needed) / pace.xpMatch);
        lines.push(t(remaining < plan.needed ? 'matchesCap' : 'matchesGoal', { count }));
      }
      if (remaining < plan.needed) lines.push(t('otherSources', { xp: fmt(plan.needed - remaining) }));
    }
  } else if (targetLevel) lines.push(t('reached', { level: targetLevel }));
  lines.push(...details);
  const budget = passBudget(included, items);
  if (budget.length) lines.push(`\n__${t('cost')}__`);
  for (const { currency, cost, have, missing } of budget) {
    const key = `battlepass.currency.${currency.split(':')[1]}`;
    const label = translate(key, lang);
    lines.push(`> ${label === key ? currency.split(':')[1] : label} **${fmt(have)}/${fmt(cost)}**` +
      (missing ? '. ' + t('missing', { amount: fmt(missing) }) : ''));
  }
  if (budget.some(b => b.missing)) lines.push(t('currencyXp'));
  else if (budget.length) lines.push(t('covered'));
  if (goals.some(g => g.state === 'pending') && !days) lines.push(t('crew'));
  return { title: t('title'), description: lines.join('\n'), footerText: 'GLOW' };
}

export async function calculatePass(interaction: ChatInputCommandInteraction) {
  const id = interaction.user.id;
  const lang = await getUserLanguage(id, interaction.locale);
  const t = calculatorTranslator(lang);
  const error = (description: string) => replyWithEpicEmbed(interaction, id, { style: 'error', description });
  const user = await UsuarioInfo.findOne({ id });
  const main = user?.deviceAuths.find(d => d.cuentaMain);
  if (!main) return replyEpicCredentialError(interaction, id, user?.deviceAuths.length ? 'noMain' : 'noCuenta');
  const { accountId, accessToken } = main;
  const ids = new Set(slots.map(key => interaction.options.getString(key)).filter((s): s is string => !!s));
  try {
    const targets = ids.size ? passTargets(await loadSeasonPassCatalog()).filter(({ reward }) => ids.has(reward.offerId)) : [];
    if (targets.length !== ids.size) return error(t('selectSuggestions'));
    const [result, dates, weekly] = await Promise.all([
      composeMCP({ profile: 'athena', operation: 'QueryProfile', accountId, accessToken, timeout: 12_000, logError: false }),
      fetchPassDates(accessToken).catch((): PassDates => ({ ends: {}, windows: new Map() })),
      fetchStwWeeklyXp(opts => composeMCP({ ...opts, timeout: 8_000 }), accountId, accessToken),
    ]);
    const profile = result.profileChanges?.find(change => change.profile)?.profile;
    const attrs = profile?.stats?.attributes;
    if (!attrs || !profile.items || (profile.accountId && profile.accountId !== accountId)) throw new Error('Missing profile');
    const book = Number.isSafeInteger(attrs.book_level) && Number.isSafeInteger(attrs.book_xp);
    const current = book ? attrs.book_level : attrs.level;
    const xp = book ? attrs.book_xp : attrs.xp;
    if (!Number.isSafeInteger(current) || !Number.isSafeInteger(xp) || current < 0 || xp < 0) throw new Error('Missing XP');
    const view = calculatorEmbed({
      current, xp, targets, dates, weekly, items: profile.items,
      level: interaction.options.getInteger('level') ?? undefined,
      days: interaction.options.getInteger('days') ?? undefined,
      rate: interaction.options.getInteger('xp_hour') ?? undefined,
    }, lang, getEmoji(interaction.client, 'warning'), Date.now(), getEmoji(interaction.client, 'vbucks'));
    await replyWithEpicEmbed(interaction, id, { ...view, style: 'info' }, { ephemeral: !interaction.ephemeral });
  } catch {
    await error(t('unavailable'));
  }
}
