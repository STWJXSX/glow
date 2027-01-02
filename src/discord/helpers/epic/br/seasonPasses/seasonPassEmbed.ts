import { ActionRowBuilder, ButtonBuilder, ButtonStyle, type Client, type EmbedBuilder } from 'discord.js';
import { GLOWHAVEN_BASE_URL, buildGlowhavenUrl } from '#helpers/core/glowhavenLinks.ts';
import { getDeveloperFooter } from '#helpers/core/embedHelper.ts';
import { getUserLanguage, resolveLanguage, translateForUser } from '#helpers/locales/index.ts';
import { buildEpicEmbed, epicEmojiLine } from '#helpers/commands/epic/epicEmbedHelper.ts';
import { DEFAULT_FORTNITE_AVATAR_URL, getMainAccountAuthor } from '#helpers/epic/account/avatarHandler.ts';
import type { PassClaimResult, SeasonPassClaimResult } from './seasonPassClaim.ts';
import { resolveRewardDisplays } from './seasonPassRewardMedia.ts';

const SLURPDB_SITE_URL = 'https://slurpdb.com';

/** Link button to the SlurpDB battle pass page (same localized paths as the site). */
export function buildSlurpBattlePassRow(lang: string, pass?: string): ActionRowBuilder<ButtonBuilder> {
  const url = buildGlowhavenUrl('/battle-pass', lang, pass ? { pass } : undefined)
    .replace(GLOWHAVEN_BASE_URL, SLURPDB_SITE_URL);
  const spanish = ['es', 'es-419'].includes(resolveLanguage(lang));
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setStyle(ButtonStyle.Link)
      .setLabel(spanish ? 'Pase de Batalla en SlurpDB' : 'SlurpDB Battle Pass')
      .setURL(url),
  );
}

/** Currencies worth showing after a claim, in display order. */
const SHOWN_CURRENCIES = [
  'accountresource:athenabattlestar',
  'accountresource:athenacategorystar',
  'accountresource:junoseasonpasscurrency',
  'accountresource:musicpassnote',
] as const;

const MAX_LISTED_REWARDS = 8;

/** Nobody is waiting for the DM, so it can wait until every reward emoji is uploaded. */
const DM_EMOJI_BUDGET_MS = 60_000;

function t(userId: string, key: string, locale: string, vars?: Record<string, string | number>): Promise<string> {
  return translateForUser(userId, `battlepass.${key}`, vars, locale);
}

export async function passLabel(userId: string, locale: string, pass: PassClaimResult): Promise<string> {
  return t(userId, `kinds.${pass.kind}`, locale);
}

/** One field per pass for the single-account embed. */
async function buildPassField(
  client: Client,
  userId: string,
  locale: string,
  lang: string,
  pass: PassClaimResult,
  emojiBudgetMs?: number,
): Promise<{ name: string; value: string }> {
  const name = await passLabel(userId, locale, pass);

  if (!pass.active) {
    return { name, value: epicEmojiLine(client, 'warning', await t(userId, 'claim.inactive', locale)) };
  }

  const lines: string[] = [];
  if (pass.claimed.length > 0) {
    lines.push(epicEmojiLine(client, 'success', await t(userId, 'claim.claimed', locale, { count: pass.claimed.length })));
    const listed = await resolveRewardDisplays(
      pass.claimed.slice(0, MAX_LISTED_REWARDS),
      lang,
      await t(userId, 'claim.unnamedSong', locale),
      emojiBudgetMs,
    );
    const shown = listed.map((r) => `${r.emoji ? `${r.emoji} ` : ''}${r.name}`);
    if (pass.claimed.length > MAX_LISTED_REWARDS) {
      shown.push(await t(userId, 'claim.more', locale, { count: pass.claimed.length - MAX_LISTED_REWARDS }));
    }
    lines.push(...shown);
  } else if (pass.remaining === 0) {
    lines.push(epicEmojiLine(client, 'success', await t(userId, 'claim.allClaimed', locale)));
  } else {
    lines.push(epicEmojiLine(client, 'warning', await t(userId, 'claim.nothingToClaim', locale)));
  }

  if (pass.remaining > 0) lines.push(await t(userId, 'claim.remaining', locale, { count: pass.remaining }));
  if (pass.rejected > 0) {
    lines.push(epicEmojiLine(client, 'warning', await t(userId, 'claim.rejected', locale, { count: pass.rejected })));
    lines.push(...pass.errors.map((e) => `-# ${e.slice(0, 180)}`));
  }
  if (!pass.premium) lines.push(await t(userId, 'claim.notPremium', locale));

  return { name, value: lines.join('\n').slice(0, 1024) };
}

async function buildBalanceLine(
  userId: string,
  locale: string,
  result: SeasonPassClaimResult,
): Promise<string | null> {
  const parts: string[] = [];
  for (const currency of SHOWN_CURRENCIES) {
    const amount = result.balances[currency];
    if (amount === undefined) continue;
    const label = await t(userId, `currency.${currency.split(':')[1]}`, locale);
    parts.push(`${label}: \`${amount}\``);
  }
  return parts.length > 0 ? parts.join(' · ') : null;
}

/** `__Pass__` followed by its details inside a quote block, and the balance at the end. */
export async function buildSeasonPassDescription(
  client: Client,
  userId: string,
  locale: string,
  lang: string,
  result: SeasonPassClaimResult,
  emojiBudgetMs?: number,
): Promise<string> {
  const sections = await Promise.all(result.passes.map((pass) => buildPassField(client, userId, locale, lang, pass, emojiBudgetMs)));
  const balance = await buildBalanceLine(userId, locale, result);
  if (balance) sections.push({ name: await t(userId, 'claim.balances', locale), value: balance });
  return sections
    .map((s) => `__${s.name}__\n${s.value.split('\n').map((line) => `> ${line}`).join('\n')}`)
    .join('\n\n')
    .slice(0, 4096);
}

/** DM of the automatic claim: same look as /battlepass claim, only with the passes that gave something. */
export async function buildAutoBattlePassDm(
  client: Client,
  discordId: string,
  account: { accountId: string; accessToken: string; displayName?: string },
  result: SeasonPassClaimResult,
): Promise<{ embeds: EmbedBuilder[]; components: ActionRowBuilder<ButtonBuilder>[] }> {
  const lang = await getUserLanguage(discordId);
  const passes = result.passes.filter((pass) => pass.claimed.length > 0);
  const displayName = account.displayName || account.accountId;
  const [description, title, author] = await Promise.all([
    buildSeasonPassDescription(client, discordId, lang, lang, { ...result, passes }, DM_EMOJI_BUDGET_MS),
    t(discordId, 'claim.title', lang),
    getMainAccountAuthor(discordId, { accountId: account.accountId, accessToken: account.accessToken, displayName }),
  ]);
  const embed = await buildEpicEmbed(discordId, {
    style: 'info',
    description,
    author: author ?? { name: displayName, iconURL: DEFAULT_FORTNITE_AVATAR_URL },
    footerKey: 'brand',
  });
  embed.setTitle(title);
  // There is no interaction here to take the developer avatar from.
  const footer = embed.data.footer;
  if (footer?.text) embed.setFooter(await getDeveloperFooter({ client }, footer.text));
  const only = passes.length === 1 && passes[0].kind !== 'battle' ? passes[0].kind : undefined;
  return { embeds: [embed], components: [buildSlurpBattlePassRow(lang, only)] };
}
