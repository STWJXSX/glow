/**
 * Standalone /xboxredeem command (ephemeral).
 * One-time Microsoft/Xbox device-code sign-in -> RedeemRealMoneyPurchases (MicrosoftStore)
 * -> immediately revokes the temporary Epic session (never saved to DB or disk).
 */

import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ComponentType,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from 'discord.js';
import type { Command } from '#structures/types.ts';
import { getEmoji } from '#helpers/core/emojis.ts';
import { log } from '#helpers/core/logger.ts';
import { buildDiscordLocalizations, translateForUser } from '#helpers/locales/index.ts';
import {
  accountSection,
  buildAccountReplyPayload,
  replyWithAccountEmbed,
} from '#helpers/commands/epic/account/accountEmbedHelper.ts';
import {
  XboxRedeemError,
  pollXboxDeviceCode,
  redeemXboxPurchasesOnce,
  startXboxDeviceCode,
} from '#helpers/epic/account/xboxRedeem.ts';

const quoteLines = (lines: string[]): string => lines.map((l) => `> ${l}`).join('\n');

const command: Command = {
  data: new SlashCommandBuilder()
    .setName('xboxredeem')
    .setDescription('Claim pending Xbox / Microsoft Store purchases without a console')
    .setNameLocalizations(buildDiscordLocalizations('xboxredeem.cmd.name'))
    .setDescriptionLocalizations(buildDiscordLocalizations('xboxredeem.cmd.description'))
    .setDMPermission(true)
    .addStringOption((opt) =>
      opt
        .setName('receipt_id')
        .setDescription('Optional specific receipt ID (default: scan all pending purchases)')
        .setNameLocalizations(buildDiscordLocalizations('xboxredeem.cmd.options.receiptId.name'))
        .setDescriptionLocalizations(buildDiscordLocalizations('xboxredeem.cmd.options.receiptId.description'))
        .setRequired(false),
    ) as SlashCommandBuilder,

  auth: false,
  deferEphemeral: true,
  cooldown: 15,

  async execute(interaction: ChatInputCommandInteraction): Promise<void> {
    const userId = interaction.user.id;
    const locale = interaction.locale;
    const client = interaction.client;
    const receiptId = interaction.options.getString('receipt_id')?.trim() || null;

    const t = (key: string, params?: Record<string, string | number>) =>
      translateForUser(userId, `xboxredeem.${key}`, params, locale);

    const confirmId = `xbr_confirm_${interaction.id}`;
    const cancelId = `xbr_cancel_${interaction.id}`;
    const alertEmoji = getEmoji(client, 'alert');
    const successEmoji = getEmoji(client, 'success');
    const errorEmoji = getEmoji(client, 'error');

    const title = await t('title');
    const introDescription = [
      accountSection(await t('sections.how')),
      quoteLines([
        await t('how.step1'),
        await t('how.step2'),
        await t('how.step3'),
      ]),
      '',
      accountSection(await t('sections.notice')),
      quoteLines([
        `${alertEmoji} ${receiptId ? await t('notice.singleReceipt', { receiptId }) : await t('notice.forceAll')}`,
        await t('notice.cleanup'),
      ]),
    ].join('\n');

    const confirmRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(confirmId)
        .setLabel(await t('buttons.confirm'))
        .setStyle(ButtonStyle.Primary),
      new ButtonBuilder()
        .setCustomId(cancelId)
        .setLabel(await t('buttons.cancel'))
        .setStyle(ButtonStyle.Secondary),
    );

    await replyWithAccountEmbed(
      interaction,
      userId,
      {
        style: 'info',
        title,
        description: introDescription,
        footerKey: 'sensitive',
      },
      { components: [confirmRow] },
    );

    const msg = await interaction.fetchReply().catch(() => null);
    if (!msg) return;

    const abortController = new AbortController();
    let clicked = false;

    const choice = await msg
      .awaitMessageComponent({
        componentType: ComponentType.Button,
        filter: (i) => i.user.id === userId && (i.customId === confirmId || i.customId === cancelId),
        time: 60_000,
      })
      .catch(() => null);

    if (!choice || choice.customId === cancelId) {
      if (choice) await choice.deferUpdate().catch(() => {});
      await replyWithAccountEmbed(
        interaction,
        userId,
        {
          style: 'info',
          title,
          description: quoteLines([await t('cancelled')]),
          footerKey: 'sensitive',
        },
        { components: [] },
      );
      return;
    }

    clicked = true;
    await choice.deferUpdate().catch(() => {});

    try {
      const start = await startXboxDeviceCode();
      const expiresTs = Math.floor(Date.now() / 1000) + start.expiresIn;

      const cancelPollId = `xbr_abort_${interaction.id}`;
      const cancelRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(cancelPollId)
          .setLabel(await t('buttons.cancel'))
          .setStyle(ButtonStyle.Danger),
      );

      const devicePayload = await buildAccountReplyPayload(
        userId,
        {
          style: 'info',
          title,
          description: [
            accountSection(await t('sections.login')),
            quoteLines([
              await t('login.open', { url: start.verificationUri }),
              await t('login.code', { code: start.userCode }),
              await t('login.expires', { time: `<t:${expiresTs}:R>` }),
            ]),
            '',
            quoteLines([await t('login.waiting')]),
          ].join('\n'),
          footerKey: 'sensitive',
        },
        interaction,
        locale,
      );

      await interaction.editReply({ ...devicePayload, components: [cancelRow] });

      const abortCollector = msg.createMessageComponentCollector({
        componentType: ComponentType.Button,
        filter: (i) => i.user.id === userId && i.customId === cancelPollId,
        time: start.expiresIn * 1000,
        max: 1,
      });
      abortCollector.on('collect', async (i) => {
        await i.deferUpdate().catch(() => {});
        abortController.abort();
      });

      let msToken: string | null = null;
      try {
        msToken = await pollXboxDeviceCode(start, abortController.signal);
        abortCollector.stop();

        await replyWithAccountEmbed(
          interaction,
          userId,
          {
            style: 'info',
            title,
            description: quoteLines([await t('redeeming')]),
            footerKey: 'sensitive',
          },
          { components: [] },
        );

        const result = await redeemXboxPurchasesOnce(msToken, receiptId);
        msToken = null;

        const grantedLines =
          result.grantedItems.length > 0
            ? result.grantedItems.map((item) => `\`${item}\``)
            : [await t('result.none')];

        const statusIcon = result.grantedItems.length > 0 ? successEmoji : alertEmoji;
        const cleanupLine = result.sessionRevoked
          ? `${successEmoji} ${await t('result.sessionDeleted')}`
          : `${alertEmoji} ${await t('result.sessionCleanupWarn')}`;

        await replyWithAccountEmbed(
          interaction,
          userId,
          {
            style: 'info',
            title,
            description: [
              accountSection(await t('sections.result')),
              quoteLines([
                `${statusIcon} **${await t('result.account')}:** ${result.epicDisplayName}`,
                `**${await t('result.notifications')}:** ${result.notificationsCount}`,
                cleanupLine,
              ]),
              '',
              accountSection(await t('sections.items')),
              quoteLines(grantedLines),
            ].join('\n'),
            footerKey: 'sensitive',
          },
          { components: [] },
        );
      } finally {
        msToken = null;
        abortCollector.stop();
      }
    } catch (error: unknown) {
      if (error instanceof XboxRedeemError) {
        if (error.code === 'login_cancelled') {
          await replyWithAccountEmbed(
            interaction,
            userId,
            { style: 'info', title, description: quoteLines([await t('cancelled')]), footerKey: 'sensitive' },
            { components: [] },
          );
          return;
        }
        await replyWithAccountEmbed(
          interaction,
          userId,
          {
            style: 'error',
            title,
            description: quoteLines([`${errorEmoji} ${await t(`errors.${error.code}`)}`, `\`${error.message}\``]),
            footerKey: 'sensitive',
          },
          { components: [] },
        );
        return;
      }

      log.epic.error({ error, clicked }, '[xboxredeem] Unexpected error');
      await replyWithAccountEmbed(
        interaction,
        userId,
        {
          style: 'error',
          title,
          description: quoteLines([`${errorEmoji} ${await t('errors.redeem_failed')}`]),
          footerKey: 'sensitive',
        },
        { components: [] },
      );
    }
  },
};

export default command;
