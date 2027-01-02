/**
 * ACCOUNT KILLSESSION SUBCOMMAND
 * Revokes a known OAuth access token or kills other active Epic sessions
 * with an explicit confirmation prompt.
 */

import axios from 'axios';
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ComponentType,
  type ChatInputCommandInteraction,
} from 'discord.js';
import { Endpoints } from '#helpers/core/endpoints.ts';
import { getEmoji } from '#helpers/core/emojis.ts';
import { log } from '#helpers/core/logger.ts';
import { createGenericErrorEmbed } from '#helpers/core/embedHelper.ts';
import { getMainAccountAuthor } from '#helpers/epic/account/avatarHandler.ts';
import { translateForUser } from '#helpers/locales/index.ts';
import UsuarioInfo from '#models/UsuarioInfo.ts';
import {
  accountSection,
  replyWithAccountEmbed,
} from './accountEmbedHelper.ts';

type KillScope = 'OTHERS_ACCOUNT_CLIENT_SERVICE' | 'OTHERS_ACCOUNT_CLIENT' | 'ALL_ACCOUNT_CLIENT';

const ALLOWED_SCOPES = new Set<KillScope>([
  'OTHERS_ACCOUNT_CLIENT_SERVICE',
  'OTHERS_ACCOUNT_CLIENT',
  'ALL_ACCOUNT_CLIENT',
]);

export async function handleKillSessionSubcommand(
  interaction: ChatInputCommandInteraction,
): Promise<void> {
  const userId = interaction.user.id;
  const client = interaction.client;
  const locale = interaction.locale;

  try {
    const user = await UsuarioInfo.findOne({ id: userId });
    if (!user) throw new Error('User not found');

    const mainAccount = user.deviceAuths.find((acc) => acc.cuentaMain);
    if (!mainAccount) throw new Error('Main account not found');

    const authorData = await getMainAccountAuthor(userId, {
      accountId: mainAccount.accountId,
      accessToken: mainAccount.accessToken,
      displayName: mainAccount.displayName,
    });

    const specificToken = interaction.options.getString('token')?.trim();
    const rawScope = interaction.options.getString('scope')?.trim() as KillScope | undefined;
    const scope: KillScope = rawScope && ALLOWED_SCOPES.has(rawScope)
      ? rawScope
      : 'OTHERS_ACCOUNT_CLIENT_SERVICE';

    if (specificToken) {
      try {
        await axios.delete(
          `${Endpoints.OAUTH_TOKEN_KILL}/${encodeURIComponent(specificToken)}`,
          {
            headers: { Authorization: `Bearer ${mainAccount.accessToken}` },
            timeout: 10_000,
          },
        );
        const title = await translateForUser(userId, 'account.killsession.title', undefined, locale);
        const desc = `${getEmoji(client, 'success')} ${await translateForUser(userId, 'account.killsession.tokenRevoked', undefined, locale)}`;
        await replyWithAccountEmbed(interaction, userId, {
          style: 'success',
          title,
          description: desc,
          author: authorData,
          footerKey: 'security',
        });
        log.epic.info({ userId }, 'Specific OAuth session token revoked');
        return;
      } catch (err: unknown) {
        log.epic.warn({ err, userId }, 'Failed to revoke specific OAuth token');
        const embed = await createGenericErrorEmbed(err, interaction);
        await interaction.editReply({ embeds: [embed] });
        return;
      }
    }

    const title = await translateForUser(userId, 'account.killsession.title', undefined, locale);
    const sectionLabel = await translateForUser(userId, 'account.killsession.section', undefined, locale);
    const scopeLabel = await translateForUser(userId, `account.killsession.scopes.${scope}`, undefined, locale);
    const warnText = await translateForUser(userId, 'account.killsession.confirmBody', undefined, locale);
    const confirmBtnLabel = await translateForUser(userId, 'account.killsession.buttons.confirm', undefined, locale);
    const cancelBtnLabel = await translateForUser(userId, 'account.killsession.buttons.cancel', undefined, locale);

    const confirmId = `killsession_confirm_${interaction.id}`;
    const cancelId = `killsession_cancel_${interaction.id}`;
    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(confirmId)
        .setLabel(confirmBtnLabel)
        .setStyle(ButtonStyle.Danger),
      new ButtonBuilder()
        .setCustomId(cancelId)
        .setLabel(cancelBtnLabel)
        .setStyle(ButtonStyle.Secondary),
    );

    await replyWithAccountEmbed(
      interaction,
      userId,
      {
        style: 'info',
        title,
        description: [
          `${getEmoji(client, 'alert')} ${warnText}`,
          '',
          accountSection(sectionLabel),
          `> \`${scope}\` — ${scopeLabel}`,
        ].join('\n'),
        author: authorData,
        footerKey: 'security',
      },
      { components: [row] },
    );

    const reply = await interaction.fetchReply();
    const collector = reply.createMessageComponentCollector({
      componentType: ComponentType.Button,
      time: 30_000,
      max: 1,
      filter: (i) => i.user.id === userId && (i.customId === confirmId || i.customId === cancelId),
    });

    collector.on('collect', async (btn) => {
      await btn.deferUpdate();
      if (btn.customId === cancelId) {
        const cancelled = await translateForUser(userId, 'account.killsession.cancelled', undefined, locale);
        await replyWithAccountEmbed(interaction, userId, {
          style: 'info',
          title,
          description: cancelled,
          author: authorData,
          footerKey: 'security',
        }, { components: [] });
        return;
      }

      try {
        await axios.delete(
          `${Endpoints.OAUTH_TOKEN_KILL_MULTIPLE}?killType=${encodeURIComponent(scope)}`,
          {
            headers: { Authorization: `Bearer ${mainAccount.accessToken}` },
            timeout: 10_000,
          },
        );
        const done = (await translateForUser(userId, 'account.killsession.bulkRevoked', undefined, locale))
          .replace('{scope}', scopeLabel);
        await replyWithAccountEmbed(interaction, userId, {
          style: 'success',
          title,
          description: `${getEmoji(client, 'success')} ${done}`,
          author: authorData,
          footerKey: 'security',
        }, { components: [] });
        log.epic.info({ userId, scope }, 'Bulk OAuth sessions killed');
      } catch (err: unknown) {
        log.epic.error({ err, userId, scope }, 'Failed to kill OAuth sessions');
        const embed = await createGenericErrorEmbed(err, interaction);
        await interaction.editReply({ embeds: [embed], components: [] });
      }
    });

    collector.on('end', async (collected) => {
      if (collected.size > 0) return;
      const expired = await translateForUser(userId, 'account.killsession.expired', undefined, locale);
      await replyWithAccountEmbed(interaction, userId, {
        style: 'info',
        title,
        description: expired,
        author: authorData,
        footerKey: 'security',
      }, { components: [] }).catch(() => undefined);
    });
  } catch (error: unknown) {
    log.epic.error({ error }, 'Error handling killsession subcommand');
    const embed = await createGenericErrorEmbed(error, interaction);
    await interaction.editReply({ embeds: [embed] });
  }
}
