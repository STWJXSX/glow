import { SlashCommandBuilder } from 'discord.js';
import type { Command } from '#structures/types.ts';
import { callCore } from '#api/glowCore.ts';
import UsuarioInfo from '#models/UsuarioInfo.ts';
import { buildDiscordLocalizations, getUserLanguage } from '#helpers/locales/index.ts';
import { getEmojiByShortName, getCoreEmojiString } from '#helpers/core/emojiService.ts';
import { log } from '#helpers/core/logger.ts';
import { getEpicAuthor, replyEpicCredentialError, replyWithEpicEmbed } from '#helpers/commands/epic/epicEmbedHelper.ts';
import { readVenturesCatalog, ventureEmbed, venturesTranslator, type VentureProfile } from '#helpers/commands/stw/ventures.ts';

const command: Command = {
  data: new SlashCommandBuilder()
    .setName('ventures').setNameLocalizations(buildDiscordLocalizations('ventures.cmd.name'))
    .setDescription('Save the World Ventures')
    .setDescriptionLocalizations(buildDiscordLocalizations('ventures.cmd.description'))
    .addSubcommand(sub => sub.setName('view').setNameLocalizations(buildDiscordLocalizations('ventures.cmd.view.name'))
      .setDescription('View your Venture level, rewards and quests')
      .setDescriptionLocalizations(buildDiscordLocalizations('ventures.cmd.view.description'))),
  auth: true,
  cooldown: 5,

  async execute(interaction) {
    const id = interaction.user.id;
    const user = await UsuarioInfo.findOne({ id });
    const main = user?.deviceAuths.find(account => account.cuentaMain);
    if (!main) return replyEpicCredentialError(interaction, id, user?.deviceAuths.length ? 'noMain' : 'noCuenta');
    const language = await getUserLanguage(id, interaction.locale);
    const t = venturesTranslator(language);
    const { accountId, accessToken, displayName } = main;
    try {
      const [catalog, profile, author] = await Promise.all([
        readVenturesCatalog(),
        callCore<VentureProfile>('ventures.view', { accountId, accessToken, language }),
        getEpicAuthor(id, { accountId, accessToken, displayName }),
      ]);
      const view = ventureEmbed(profile, catalog, language, (key, fallback) =>
        getCoreEmojiString(key) ?? getEmojiByShortName(key, fallback));
      await replyWithEpicEmbed(interaction, id, { ...view, style: 'info', author, footerText: 'GLOW  •  ' + t('title') });
    } catch (error) {
      log.commands.warn({ reason: error instanceof Error ? error.message : 'unavailable' }, '[ventures] View failed');
      await replyWithEpicEmbed(interaction, id, {
        style: 'error',
        description: t('failed'),
      });
    }
  },
};

export default command;
