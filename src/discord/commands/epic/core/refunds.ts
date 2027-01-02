/**
 * Standalone /refunds command (ephemeral, strictly READ-ONLY).
 * Never executes RefundMtxPurchase — only reads common_core mtx_purchase_history
 * to show return tickets, 24h cancel window, free/special refunds, and eligible purchases.
 */

import { SlashCommandBuilder, type ChatInputCommandInteraction } from 'discord.js';
import type { Command } from '#structures/types.ts';
import UsuarioInfo from '#models/UsuarioInfo.ts';
import { composeMCP } from '#helpers/epic/utils/mcp.ts';
import { getEmoji } from '#helpers/core/emojis.ts';
import { log } from '#helpers/core/logger.ts';
import { createGenericErrorEmbed } from '#helpers/core/embedHelper.ts';
import { getMainAccountAuthor } from '#helpers/epic/account/avatarHandler.ts';
import { buildDiscordLocalizations, translateForUser } from '#helpers/locales/index.ts';
import {
  accountSection,
  replyAccountCredentialError,
  replyWithAccountEmbed,
} from '#helpers/commands/epic/account/accountEmbedHelper.ts';

interface PurchaseLootEntry {
  itemType?: string;
}

interface MtxPurchase {
  offerId?: string;
  purchaseId?: string;
  purchaseDate?: string;
  refundDate?: string | null;
  undoTimeout?: string | null;
  expirationDate?: string | null;
  freeRefundEligible?: boolean;
  totalMtxPaid?: number;
  lootResult?: PurchaseLootEntry[];
}

interface MtxPurchaseHistory {
  refundsUsed?: number;
  refundCredits?: number;
  tokenRefreshReferenceTime?: string | null;
  purchases?: MtxPurchase[];
}

const MAX_SHOWN = 8;
const MAX_REFUND_CREDITS = 3;
const YEAR_MS = 365 * 86_400_000;

function quoteLines(lines: string[]): string {
  return lines.map((l) => `> ${l}`).join('\n');
}

function parseMs(iso: string | null | undefined): number {
  if (!iso) return NaN;
  return Date.parse(iso);
}

function computeNextTicketRefreshUnix(
  refIso: string | null | undefined,
  credits: number,
  now = Date.now(),
): number | null {
  if (credits >= MAX_REFUND_CREDITS) return null;
  const refMs = parseMs(refIso);
  if (!Number.isFinite(refMs)) return null;
  let nextMs = refMs;
  while (nextMs <= now) {
    nextMs += YEAR_MS;
  }
  return Math.floor(nextMs / 1000);
}

function formatPurchaseLabel(purchase: MtxPurchase): string {
  const firstType = purchase.lootResult?.[0]?.itemType ?? '';
  if (!firstType) return purchase.offerId?.slice(0, 24) ?? 'Item';
  const raw = firstType.includes(':') ? firstType.slice(firstType.indexOf(':') + 1) : firstType;
  const cleaned = raw
    .replace(/^(?:cid|bid|character|backpack|pickaxe|glider|wrap|emote|eid)_(?:[a-z]_)?(?:\d+_)?/i, '')
    .replace(/_/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .trim();
  const extra = (purchase.lootResult?.length ?? 0) > 1 ? ` (+${(purchase.lootResult?.length ?? 1) - 1})` : '';
  return `${cleaned || raw}${extra}`;
}

const command: Command = {
  data: new SlashCommandBuilder()
    .setName('refunds')
    .setDescription('Check your Fortnite return tickets and refund eligibility (read-only)')
    .setNameLocalizations(buildDiscordLocalizations('refunds.cmd.name'))
    .setDescriptionLocalizations(buildDiscordLocalizations('refunds.cmd.description'))
    .setDMPermission(true)
    .addSubcommand((sub) =>
      sub
        .setName('eligibility')
        .setDescription('Show return tickets, 24h cancels, free refunds and eligible purchases')
        .setNameLocalizations(buildDiscordLocalizations('refunds.cmd.subcommands.eligibility.name'))
        .setDescriptionLocalizations(buildDiscordLocalizations('refunds.cmd.subcommands.eligibility.description')),
    ) as SlashCommandBuilder,

  auth: true,
  deferEphemeral: true,
  cooldown: 10,

  async execute(interaction: ChatInputCommandInteraction): Promise<void> {
    const userId = interaction.user.id;
    const locale = interaction.locale;
    const client = interaction.client;

    if (interaction.options.getSubcommand() !== 'eligibility') return;

    const t = (key: string, params?: Record<string, string | number>) =>
      translateForUser(userId, `refunds.${key}`, params, locale);

    try {
      const user = await UsuarioInfo.findOne({ id: userId });
      if (!user?.deviceAuths?.length) {
        await replyAccountCredentialError(interaction, userId, 'noCuenta');
        return;
      }
      const mainAccount = user.deviceAuths.find((acc) => acc.cuentaMain);
      if (!mainAccount) {
        await replyAccountCredentialError(interaction, userId, 'noMain');
        return;
      }

      const [authorData, ccRes] = await Promise.all([
        getMainAccountAuthor(userId, {
          accountId: mainAccount.accountId,
          accessToken: mainAccount.accessToken,
          displayName: mainAccount.displayName,
        }),
        composeMCP({
          operation: 'QueryProfile',
          profile: 'common_core',
          accountId: mainAccount.accountId,
          accessToken: mainAccount.accessToken,
        }),
      ]);

      const attrs = (ccRes?.profileChanges?.[0]?.profile?.stats?.attributes ?? {}) as Record<string, unknown>;
      const hist = (attrs.mtx_purchase_history ?? {}) as MtxPurchaseHistory;

      const credits = typeof hist.refundCredits === 'number' ? hist.refundCredits : 0;
      const used = typeof hist.refundsUsed === 'number' ? hist.refundsUsed : 0;
      const now = Date.now();
      const refreshUnix = computeNextTicketRefreshUnix(hist.tokenRefreshReferenceTime, credits, now);

      const ticketLines = [
        `**${await t('fields.available')}:** ${credits}/${MAX_REFUND_CREDITS}`,
        `**${await t('fields.used')}:** ${used}`,
      ];
      if (refreshUnix !== null) {
        ticketLines.push(
          `**${await t('fields.nextRefresh')}:** <t:${refreshUnix}:R> (<t:${refreshUnix}:d>)`,
        );
      }

      const purchases = Array.isArray(hist.purchases) ? [...hist.purchases].reverse() : [];
      const eligibleLines: string[] = [];

      const successEmoji = getEmoji(client, 'success');
      const alertEmoji = getEmoji(client, 'alert');

      const tagCancel = await t('tags.cancel24h');
      const tagFree = await t('tags.freeRefund');
      const tagTicket = await t('tags.ticket');
      const vbucksWord = await t('fields.vbucks');

      for (const p of purchases) {
        if (eligibleLines.length >= MAX_SHOWN) break;
        if (p.refundDate) continue;

        const undoMs = parseMs(p.undoTimeout);
        const expMs = parseMs(p.expirationDate);
        const canCancel24h = Number.isFinite(undoMs) && undoMs > now;
        const canFree = p.freeRefundEligible === true && (!Number.isFinite(expMs) || expMs > now);
        const canTicket = Number.isFinite(expMs) && expMs > now && (p.totalMtxPaid ?? 0) > 0;

        if (!canCancel24h && !canFree && !canTicket) continue;

        const tags: string[] = [];
        if (canCancel24h) tags.push(`\`${tagCancel}\``);
        if (canFree) tags.push(`\`${tagFree}\``);
        if (!canCancel24h && !canFree && canTicket) tags.push(`\`${tagTicket}\``);

        const price = typeof p.totalMtxPaid === 'number' ? `${p.totalMtxPaid.toLocaleString()} ${vbucksWord}` : '';
        const deadlineMs = canCancel24h ? undoMs : expMs;
        const deadlineText = Number.isFinite(deadlineMs) ? ` · <t:${Math.floor(deadlineMs / 1000)}:R>` : '';

        eligibleLines.push(
          `${successEmoji} **${formatPurchaseLabel(p)}**${price ? ` · ${price}` : ''} ${tags.join(' ')}${deadlineText}`,
        );
      }

      if (eligibleLines.length === 0) {
        eligibleLines.push(await t('empty'));
      }

      const description = [
        accountSection(await t('sections.tickets')),
        quoteLines(ticketLines),
        '',
        accountSection(await t('sections.eligible')),
        quoteLines(eligibleLines),
        '',
        accountSection(await t('sections.notice')),
        quoteLines([`${alertEmoji} ${await t('notice')}`]),
      ].join('\n');

      await replyWithAccountEmbed(interaction, userId, {
        style: 'info',
        title: await t('title'),
        description,
        author: authorData,
        footerKey: 'sensitive',
        timestamp: false,
      });
    } catch (error: unknown) {
      log.epic.error({ error }, 'Error executing /refunds eligibility');
      const embed = await createGenericErrorEmbed(error, interaction);
      await interaction.editReply({ embeds: [embed] });
    }
  },
};

export default command;
