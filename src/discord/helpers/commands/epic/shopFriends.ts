/**
 * /shop friends — which of today's shop items a friend already owns.
 * Ownership comes from friendShopOwnership.ts (gift eligibility checks via the Cloudflare Worker,
 * VPS as last resort). Jam Tracks and bundles are skipped (bundle items are checked on their own).
 * The reply is the summary plus a shop-style image of the owned items.
 */

import {
  AttachmentBuilder,
  type AutocompleteInteraction,
  type ChatInputCommandInteraction,
} from 'discord.js';
import axios from 'axios';
import { Endpoints } from '#helpers/core/endpoints.ts';
import { log } from '#helpers/core/logger.ts';
import { translateForUser } from '#helpers/locales/index.ts';
import { getFortniteApiLanguageCode } from '#helpers/locales/fortniteApi.ts';
import { refreshAccountToken } from '#helpers/epic/auth/tokenRefresh.ts';
import { getFriendsWithNames, type EpicFriend } from '#helpers/epic/friends/friendsList.ts';
import { fetchShopCatalog } from '#helpers/epic/br/shop/remoteShopCatalog.ts';
import {
  checkFriendShopOwnership,
  isFriendShopCached,
  type OfferOwnership,
} from '#helpers/epic/br/shop/friendShopOwnership.ts';
import { fetchOwnedShopImage } from '#helpers/epic/br/shop/ownedShopImage.ts';
import { replyPremiumRequired } from '#helpers/core/client/gatewayMessageHelper.ts';
import { checkCommandPremiumRequirements } from '#helpers/core/client/premium.ts';
import type { Command } from '#structures/types.ts';
import {
  buildEpicReplyPayload,
  getEpicAuthor,
  replyEpicCredentialError,
  replyEpicCustomError,
  replyWithEpicEmbed,
  stripAutocompleteLabel,
} from '#helpers/commands/epic/epicEmbedHelper.ts';
import UsuarioInfo from '#models/UsuarioInfo.ts';

const ACCOUNT_ID_REGEX = /^[0-9a-f]{32}$/i;
const VIEWS: OfferOwnership[] = ['owned', 'not_owned', 'unknown'];
const OWNED_IMAGE_NAME = 'owned.webp';

/**
 * One fresh friend check per user every 2 minutes: a full shop is ~230 Epic calls and each
 * egress IP only refills ~200 every ~2 minutes. Answers served fully from cache don't count.
 */
const FRESH_CHECK_COOLDOWN_MS = 2 * 60 * 1000;
const lastFreshCheck = new Map<string, number>();

function cooldownRemainingMs(userId: string): number {
  const last = lastFreshCheck.get(userId);
  if (!last) return 0;
  const left = last + FRESH_CHECK_COOLDOWN_MS - Date.now();
  if (left <= 0) lastFreshCheck.delete(userId);
  return Math.max(0, left);
}

type T = (key: string, vars?: Record<string, string | number>) => Promise<string>;

function translator(interaction: ChatInputCommandInteraction | AutocompleteInteraction): T {
  return (key, vars) => translateForUser(interaction.user.id, key, vars, interaction.locale);
}

// ── Autocomplete ────────────────────────────────────────────

export async function autocompleteShopFriend(interaction: AutocompleteInteraction): Promise<void> {
  const t = translator(interaction);
  const focused = interaction.options.getFocused().trim();
  const reply = async (key: string, value: string) =>
    interaction.respond([{ name: stripAutocompleteLabel(await t(key)), value }]);

  try {
    const user = await UsuarioInfo.findOne({ id: interaction.user.id });
    const main = user?.deviceAuths?.find((acc: any) => acc.cuentaMain);
    if (!main) return void (await reply('shop.friends.autocomplete.noAccount', 'error'));

    if (ACCOUNT_ID_REGEX.test(focused)) {
      return void (await interaction.respond([{ name: `${focused} (Account ID)`, value: focused }]));
    }

    const friends = await getFriendsWithNames(main.accountId, main.accessToken);
    if (friends.length === 0) return void (await reply('shop.friends.autocomplete.noFriends', 'no_friends'));

    const needle = focused.toLowerCase();
    const matches = friends
      .filter((f) => f.displayName.toLowerCase().includes(needle))
      .sort((a, b) => a.displayName.localeCompare(b.displayName))
      .slice(0, 25);
    if (matches.length === 0) return void (await reply('shop.friends.autocomplete.noMatch', 'no_friends'));

    await interaction.respond(
      matches.map((f) => ({ name: f.displayName.slice(0, 100), value: `${f.displayName}|${f.accountId}`.slice(0, 100) })),
    );
  } catch (error) {
    log.epic.warn({ error }, '[ShopFriends] Autocomplete failed');
    await reply('shop.friends.autocomplete.error', 'error').catch(() => {});
  }
}

// ── Friend resolution ───────────────────────────────────────

async function resolveFriend(
  input: string,
  main: { accountId: string; accessToken: string },
): Promise<EpicFriend | null> {
  if (input.includes('|')) {
    const idx = input.lastIndexOf('|');
    const accountId = input.slice(idx + 1);
    if (ACCOUNT_ID_REGEX.test(accountId)) return { displayName: input.slice(0, idx), accountId };
  }

  if (ACCOUNT_ID_REGEX.test(input)) {
    try {
      const res = await axios.get<Array<{ id: string; displayName: string }>>(
        `${Endpoints.ACCOUNT_PUBLIC}?accountId=${input}`,
        { headers: { Authorization: `bearer ${main.accessToken}` }, timeout: 5_000 },
      );
      return { accountId: input, displayName: res.data?.[0]?.displayName || input };
    } catch {
      return { accountId: input, displayName: input };
    }
  }

  // Typed a name without picking a suggestion: match it against the friend list.
  const friends = await getFriendsWithNames(main.accountId, main.accessToken).catch(() => []);
  const needle = input.toLowerCase();
  return (
    friends.find((f) => f.displayName.toLowerCase() === needle) ??
    (() => {
      const partial = friends.filter((f) => f.displayName.toLowerCase().includes(needle));
      return partial.length === 1 ? partial[0] : null;
    })()
  );
}

// ── Command ─────────────────────────────────────────────────

export async function handleShopFriends(interaction: ChatInputCommandInteraction): Promise<void> {
  const userId = interaction.user.id;
  const t = translator(interaction);
  const client = interaction.client;

  const premium = await checkCommandPremiumRequirements(
    { prem: true } as Command,
    userId,
    interaction.guildId,
    client,
  );
  if (!premium.allowed) {
    await replyPremiumRequired(interaction, premium.reason ?? 'premium_required');
    return;
  }

  const rawFriend = interaction.options.getString('friend', true).trim();
  if (!rawFriend || ['no_friends', 'error'].includes(rawFriend)) {
    await replyEpicCustomError(interaction, userId, 'shop.friends.errors.invalidFriend');
    return;
  }

  const user = await UsuarioInfo.findOne({ id: userId });
  if (!user?.deviceAuths?.length) return replyEpicCredentialError(interaction, userId, 'noCuenta');
  const mainAccount = user.deviceAuths.find((acc: any) => acc.cuentaMain);
  if (!mainAccount) return replyEpicCredentialError(interaction, userId, 'noMain');

  const [{ account, error: tokenError }, author, language] = await Promise.all([
    refreshAccountToken(user, mainAccount.accountId),
    getEpicAuthor(userId),
    getFortniteApiLanguageCode(userId, interaction.locale),
  ]);
  if (tokenError || !account) {
    await replyEpicCustomError(interaction, userId, 'shop.friends.errors.token');
    return;
  }

  const [friend, catalog] = await Promise.all([
    resolveFriend(rawFriend, account),
    fetchShopCatalog(language),
  ]);
  if (!friend) {
    await replyEpicCustomError(interaction, userId, 'shop.friends.errors.invalidFriend');
    return;
  }
  if (friend.accountId === account.accountId) {
    await replyEpicCustomError(interaction, userId, 'shop.friends.errors.self');
    return;
  }
  if (!catalog) {
    await replyEpicCustomError(interaction, userId, 'shop.friends.errors.shopUnavailable');
    return;
  }

  // Cooldown only when Epic has to be asked; cached answers are free.
  const needsFreshCheck = !isFriendShopCached(account.accountId, friend.accountId, catalog);
  if (needsFreshCheck) {
    const left = cooldownRemainingMs(userId);
    if (left > 0) {
      await replyWithEpicEmbed(interaction, userId, {
        style: 'warning',
        description: await t('shop.friends.errors.cooldown', {
          time: `<t:${Math.ceil((Date.now() + left) / 1000)}:R>`,
        }),
        author,
        footerKey: 'brand',
      });
      return;
    }
    lastFreshCheck.set(userId, Date.now()); // reserve now so double clicks don't run twice
  }

  const result = await checkFriendShopOwnership(account, friend.accountId, catalog);

  // Nothing useful was learned: don't make the user wait to retry / pick another friend.
  if (needsFreshCheck && (result.fatal || result.stats.worker + result.stats.warp + result.stats.vps === 0)) {
    lastFreshCheck.delete(userId);
  }

  if (result.fatal) {
    const key = `shop.friends.errors.${result.fatal}`;
    await replyEpicCustomError(interaction, userId, key);
    return;
  }
  if (result.items.length === 0) {
    await replyEpicCustomError(interaction, userId, 'shop.friends.errors.noGiftable');
    return;
  }

  const counts: Record<OfferOwnership, number> = { owned: 0, not_owned: 0, unknown: 0 };
  const ownedIds: string[] = [];
  for (const item of result.items) {
    const state = result.states.get(item.offerId) ?? 'unknown';
    counts[state] += 1;
    if (state === 'owned') ownedIds.push(item.offerId);
  }

  const [label, intro, checkedLine] = await Promise.all([
    Promise.all(VIEWS.map((v) => t(`shop.friends.views.${v}`))),
    t('shop.friends.intro', { friend: friend.displayName }),
    t('shop.friends.checked', { checked: result.items.length - counts.unknown, total: result.items.length }),
  ]);

  // Top part + a shop-style image of the owned items (exporter render). The embed goes out
  // first; the image is attached when it arrives.
  const render = (image: Buffer | null) =>
    buildEpicReplyPayload(
      userId,
      {
        style: 'info',
        description: [`> ${intro}`, `-# ${checkedLine}`].join('\n'),
        fields: VIEWS.map((v, i) => ({ name: label[i], value: `> ${counts[v]}`, inline: true })),
        author,
        footerKey: 'brand',
        image: image ? `attachment://${OWNED_IMAGE_NAME}` : undefined,
      },
      interaction,
      interaction.locale,
      image ? [new AttachmentBuilder(image, { name: OWNED_IMAGE_NAME })] : [],
    );

  const imagePromise = ownedIds.length ? fetchOwnedShopImage(language, ownedIds) : Promise.resolve(null);
  await interaction.editReply(await render(null));
  const image = await imagePromise;
  if (image) await interaction.editReply(await render(image)).catch(() => {});
}
