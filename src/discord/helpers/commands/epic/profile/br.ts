/**
 * /profile br: season, ranked, lifetime and per-mode Battle Royale stats of the main account.
 * Buttons below switch every stats block to one input (keyboard & mouse, controller, touch).
 */

import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChatInputCommandInteraction,
  ComponentType,
  type Message,
} from 'discord.js';
import { getEmoji } from '#helpers/core/emojis.ts';
import { getCoreEmojiEntry, getCoreEmojiString } from '#helpers/core/emojiService.ts';
import { getUserLanguage, translateForUser } from '#helpers/locales/index.ts';
import { composeMCP } from '#helpers/epic/utils/mcp.ts';
import { getMainAccountAuthor } from '#helpers/epic/account/avatarHandler.ts';
import { buildEpicEmbed } from '#helpers/commands/epic/epicEmbedHelper.ts';
import { log } from '#helpers/core/logger.ts';
import UsuarioInfo from '#models/UsuarioInfo.ts';
import {
  BR_INPUTS,
  BR_SQUADS,
  fetchBrProfileStats,
  kd,
  rankLabel,
  winRate,
  type BrAcc,
  type BrInputFilter,
  type BrStatsResult,
  type RankedResult,
} from '#helpers/epic/br/brStats.ts';
import { fetchBrAccolades, type BrAccoladesSummary } from '#helpers/epic/br/brAccolades.ts';

interface AthenaSummary {
  seasonNum: number | null;
  seasonLevel: number | null;
  passLevel: number | null;
  seasonWins: number | null;
  lastMatch: number | null;
  best: { season: number; wins: number } | null;
}

function summarizeAthena(attrs: Record<string, any>): AthenaSummary {
  const past: any[] = Array.isArray(attrs.past_seasons) ? attrs.past_seasons : [];
  let best: AthenaSummary['best'] = null;
  for (const s of past) {
    if (typeof s?.numWins === 'number' && typeof s?.seasonNumber === 'number' && (!best || s.numWins > best.wins)) {
      best = { season: s.seasonNumber, wins: s.numWins };
    }
  }
  const lastMatch = attrs.last_match_end_datetime ? Date.parse(attrs.last_match_end_datetime) : NaN;
  return {
    seasonNum: typeof attrs.season_num === 'number' ? attrs.season_num : null,
    seasonLevel: typeof attrs.level === 'number' ? attrs.level : null,
    passLevel: typeof attrs.book_level === 'number' ? attrs.book_level : null,
    seasonWins: typeof attrs.season?.numWins === 'number' ? attrs.season.numWins : null,
    lastMatch: Number.isFinite(lastMatch) ? lastMatch : null,
    best: best && best.wins > 0 ? best : null,
  };
}

function emoji(key: string): string {
  return getCoreEmojiString(key) ?? '';
}

function line(icon: string, text: string): string {
  return icon ? `${icon} ${text}` : text;
}

async function buildDescription(
  userId: string,
  locale: string | null,
  lang: string,
  athena: AthenaSummary,
  stats: BrStatsResult,
  ranked: RankedResult | null,
  accolades: BrAccoladesSummary | null,
  input: BrInputFilter,
): Promise<string> {
  const t = (key: string, params?: Record<string, string | number>) =>
    translateForUser(userId, `profile.br.v2.${key}`, params, locale);
  const nf = new Intl.NumberFormat(lang);
  const n = (v: number) => nf.format(Math.round(v));
  const dec = (v: number) => new Intl.NumberFormat(lang, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(v);
  const pct = (v: number) => `${new Intl.NumberFormat(lang, { maximumFractionDigits: 1 }).format(v)}%`;
  const hours = (minutes: number) => {
    const d = Math.floor(minutes / 1440);
    const h = Math.floor((minutes % 1440) / 60);
    return d > 0 ? `${d}d ${h}h` : `${h}h ${Math.round(minutes % 60)}m`;
  };
  const [wordWins, wordMatches, wordKills, wordKd, wordPlayed] = await Promise.all(
    ['wins', 'matches', 'kills', 'kd', 'played'].map((k) => t(k)),
  );

  const statLines = (acc: BrAcc): string[] => [
    line(emoji('br_wins'), `**${n(acc.wins)}** ${wordWins} · **${n(acc.matches)}** ${wordMatches} (${pct(winRate(acc))})`),
    line(emoji('br_kills'), `**${n(acc.kills)}** ${wordKills} · ${wordKd} **${dec(kd(acc))}**`),
    line(emoji('br_time'), `**${hours(acc.minutes)}** ${wordPlayed}`),
  ];

  const quote = (lines: string[]) => lines.map((l) => `> ${l}`).join('\n');
  const sections: string[] = [];

  // Season
  const season: string[] = [];
  if (athena.seasonLevel !== null || athena.passLevel !== null) {
    season.push(line(emoji('br_level'), await t('level', { level: athena.seasonLevel ?? 0, pass: athena.passLevel ?? 0 })));
  }
  const seasonAcc = stats.season?.[input].total;
  if (seasonAcc && seasonAcc.matches > 0) {
    season.push(...statLines(seasonAcc).slice(0, 2));
  } else if (input === 'all' && athena.seasonWins !== null) {
    season.push(line(emoji('br_wins'), `**${n(athena.seasonWins)}** ${wordWins}`));
  }
  if (season.length) {
    const title = athena.seasonNum !== null ? await t('season', { n: athena.seasonNum }) : await t('season', { n: '' });
    sections.push(`__${title.trim()}__\n${quote(season)}`);
  }

  // Ranked (independent of input)
  if (ranked?.rows.length) {
    const unranked = await t('unranked');
    const rows = ranked.rows.map((r) => {
      if (!r.slug) return `${r.label}: ${unranked}`;
      const icon = emoji(`rank_${r.slug}`);
      const detail = r.slug === 'unreal'
        ? (r.ranking ? ` · #${n(r.ranking)}` : '')
        : ` · ${pct(r.progress * 100)}`;
      return line(icon, `${r.label}: **${rankLabel(r.slug)}**${detail}`);
    });
    sections.push(`__${await t('ranked')}__\n${quote(rows)}`);
  }

  // Lifetime + modes
  const life = stats.lifetime?.[input];
  if (!stats.lifetime) {
    sections.push(`-# ${await t('private')}`);
  } else if (!life || life.total.matches <= 0) {
    sections.push(`__${await t('lifetime')}__\n> ${await t('noMatches')}`);
  } else {
    sections.push(`__${await t('lifetime')}__\n${quote(statLines(life.total))}`);
    const modeRows: string[] = [];
    for (const sq of BR_SQUADS) {
      const acc = life.squads[sq];
      if (acc.matches <= 0) continue;
      modeRows.push(`${await t(sq)}: **${n(acc.wins)}** ${wordWins} · ${wordKd} **${dec(kd(acc))}**`);
    }
    if (modeRows.length) sections.push(`__${await t('modes')}__\n${quote(modeRows)}`);
  }

  // Seasonal accolades (EOS Inventory v3, independent of input)
  if (accolades && accolades.uniqueCount > 0) {
    const accLines: string[] = [
      await t('accoladesSummary', { unique: n(accolades.uniqueCount), total: n(accolades.totalEarned) }),
    ];
    if (accolades.pendingCount > 0) {
      accLines.push(await t('accoladesPending', { count: n(accolades.pendingCount) }));
    }
    if (accolades.pinnedName) {
      accLines.push(await t('accoladesPinned', { name: accolades.pinnedName }));
    }
    if (accolades.top.length > 0) {
      const topText = accolades.top.map((e) => `${e.label} (×${n(e.count)})`).join(', ');
      accLines.push(await t('accoladesTop', { items: topText }));
    }
    const accTitle = await t('accolades', { season: accolades.season });
    sections.push(`__${accTitle}__\n${quote(accLines)}`);
  }

  // Footer lines
  const tail: string[] = [];
  if (athena.best && input === 'all') tail.push(await t('best', { season: athena.best.season, wins: n(athena.best.wins) }));
  const last = athena.lastMatch ?? stats.lastPlayed;
  if (last) tail.push(await t('lastMatch', { time: `<t:${Math.floor(last / 1000)}:R>` }));
  if (tail.length) sections.push(tail.map((l) => `-# ${l}`).join('\n'));

  return sections.join('\n\n').slice(0, 4096);
}

async function buildInputRow(
  userId: string,
  locale: string | null,
  customPrefix: string,
  stats: BrStatsResult,
  selected: BrInputFilter,
): Promise<ActionRowBuilder<ButtonBuilder> | null> {
  if (!stats.lifetime) return null;
  const available = BR_INPUTS.filter((i) => (stats.lifetime![i].total.matches ?? 0) > 0);
  if (available.length < 2) return null;

  const row = new ActionRowBuilder<ButtonBuilder>();
  for (const id of ['all', ...available] as BrInputFilter[]) {
    const label = await translateForUser(userId, `profile.br.v2.${id}`, undefined, locale);
    const button = new ButtonBuilder()
      .setCustomId(`${customPrefix}:${id}`)
      .setLabel(label)
      .setStyle(id === selected ? ButtonStyle.Primary : ButtonStyle.Secondary)
      .setDisabled(id === selected);
    const entry = id === 'all' ? null : getCoreEmojiEntry(`input_${id}`);
    if (entry) button.setEmoji({ id: entry.discordId, name: entry.discordName, animated: entry.animated });
    row.addComponents(button);
  }
  return row;
}

export async function handleBR(interaction: ChatInputCommandInteraction): Promise<void> {
  const userId = interaction.user.id;
  const locale = interaction.locale;
  const client = interaction.client;

  const user = await UsuarioInfo.findOne({ id: userId });
  const mainAccount = user?.deviceAuths?.find((acc: any) => acc.cuentaMain);
  const errorEmbed = async () =>
    buildEpicEmbed(userId, {
      style: 'error',
      description: await translateForUser(userId, 'profile.br.errors.statsNotAvailable', { emoji: getEmoji(client, 'error') }, locale),
    }, interaction, locale);

  if (!mainAccount) {
    await interaction.editReply({ embeds: [await errorEmbed()] });
    return;
  }

  const [authorData, lang, athenaRes, brRes, accolades] = await Promise.all([
    getMainAccountAuthor(userId),
    getUserLanguage(userId, locale),
    composeMCP({
      operation: 'QueryProfile',
      profile: 'athena',
      accountId: mainAccount.accountId,
      accessToken: mainAccount.accessToken,
    }).catch((err: unknown) => {
      log.epic.warn({ err: (err as Error)?.message, userId }, '[profile br] athena QueryProfile failed');
      return null;
    }),
    fetchBrProfileStats(mainAccount.accountId, mainAccount.accessToken),
    fetchBrAccolades(mainAccount.accessToken),
  ]);

  const attrs = (athenaRes as any)?.profileChanges?.[0]?.profile?.stats?.attributes;
  if (!attrs && !brRes.stats.lifetime && !brRes.ranked) {
    await interaction.editReply({ embeds: [await errorEmbed()] });
    return;
  }
  const athena = summarizeAthena(attrs ?? {});

  const prefix = `profilebr:${interaction.id}`;
  const render = async (input: BrInputFilter) => {
    const embed = await buildEpicEmbed(userId, {
      style: 'info',
      description: await buildDescription(userId, locale, lang, athena, brRes.stats, brRes.ranked, accolades, input),
      author: authorData,
      footerKey: 'brand',
    }, interaction, locale);
    const row = await buildInputRow(userId, locale, prefix, brRes.stats, input);
    return { embeds: [embed], components: row ? [row] : [] };
  };

  const first = await render('all');
  await interaction.editReply({ content: null, ...first });
  if (!first.components.length) return;

  const msg = (await interaction.fetchReply().catch(() => null)) as Message | null;
  if (!msg) return;
  const collector = msg.createMessageComponentCollector({
    componentType: ComponentType.Button,
    filter: (i) => i.customId.startsWith(`${prefix}:`) && i.user.id === userId,
    idle: 180_000,
  });
  collector.on('collect', async (button) => {
    const input = button.customId.slice(prefix.length + 1) as BrInputFilter;
    await button.update(await render(input)).catch(() => null);
  });
  collector.on('end', () => {
    interaction.editReply({ components: [] }).catch(() => null);
  });
}
