import { escapeMarkdown, type Client, type EmbedBuilder } from 'discord.js';
import { getEmoji } from '#helpers/core/emojis.ts';
import { getUserLanguage, translateForUser } from '#helpers/locales/index.ts';
import { cosmeticTypeEmoji } from '#helpers/epic/br/cosmeticTypeEmoji.ts';
import { DEFAULT_FORTNITE_AVATAR_URL, getMainAccountAuthor } from '#helpers/epic/account/avatarHandler.ts';
import { buildEpicEmbed } from '#helpers/commands/epic/epicEmbedHelper.ts';
import { getDeveloperFooter } from '#helpers/core/embedHelper.ts';
import type { RewardGraphCatalog } from '#helpers/epic/br/winterfest/rewardGraphCatalog.ts';
import { staticEventGraph, staticReward, staticRewardByItem } from '#helpers/epic/br/winterfest/s44WinterfestRewards.ts';
import { grantedLabel, type EventAccount, type EventGraphState, type GrantedItem, type OpenResult } from '#helpers/epic/br/winterfest/winterfest.ts';

export const WINTERFEST_THUMBNAIL_URL = 'https://glowhaven.site/static/img/events/winterfest-s44.webp';

/** Cosmetic type of a granted item: static S44 data first, else the templateId prefix ("AthenaGlider"). */
function grantedKind(item: GrantedItem, graphTemplateId: string): string {
  return (staticReward(staticEventGraph(graphTemplateId), item.templateId) ?? staticRewardByItem(item.templateId))?.kind
    ?? item.templateId.split(':')[0] ?? '';
}

/**
 * Auto Winterfest DM, styled like the /winterfest panel: account author with avatar, event thumbnail,
 * one "<success> Your present has been claimed: <type> Name" line per opened present, plus the campfire XP.
 */
export async function buildWinterfestClaimEmbed(
  client: Client | undefined,
  discordId: string,
  account: EventAccount,
  opened: OpenResult[],
  state: EventGraphState | null,
  catalog: RewardGraphCatalog | null,
  campfireXp = 0,
): Promise<EmbedBuilder> {
  const templateId = state?.templateId ?? '';
  const success = getEmoji(client, 'success');
  const lang = await getUserLanguage(discordId);
  // One line per opened present: its main reward and any bonus rewards, each with its type icon.
  const lines = await Promise.all(opened.filter((present) => present.ok).map((present) => {
    const reward = present.items.length
      ? present.items.map((item) =>
        `${cosmeticTypeEmoji(grantedKind(item, templateId))} **${escapeMarkdown(grantedLabel(item, catalog, templateId, lang))}**`).join(', ')
      : `**${escapeMarkdown(present.nodeId)}**`;
    return translateForUser(discordId, 'autowinterfest.dm.claimed', { reward }).then((text) => `${success} ${text}`);
  }));
  if (campfireXp > 0) {
    const xp = campfireXp.toLocaleString(lang);
    lines.push(`${success} ${await translateForUser(discordId, 'autowinterfest.dm.campfire', { xp })}`);
  }

  const displayName = account.displayName || account.accountId;
  const author = await getMainAccountAuthor(discordId, {
    accountId: account.accountId, accessToken: account.accessToken, displayName,
  });
  const embed = await buildEpicEmbed(discordId, {
    style: 'info',
    description: lines.join('\n').slice(0, 4000),
    thumbnail: WINTERFEST_THUMBNAIL_URL,
    author: author ?? { name: displayName, iconURL: DEFAULT_FORTNITE_AVATAR_URL },
    footerKey: 'brand',
  });
  // Outside a command there is no interaction to resolve the developer avatar from: use the bot client.
  const footer = embed.data.footer;
  if (client && footer?.text) embed.setFooter(await getDeveloperFooter({ client }, footer.text));
  return embed;
}
