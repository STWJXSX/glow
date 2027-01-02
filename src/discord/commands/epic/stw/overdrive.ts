/**
 * Standalone /overdrive command (public, no Epic login required).
 * Displays the official Save the World Heroic Hours schedule and class rotation
 * from communities.epicgames.com.
 */

import { SlashCommandBuilder, type ChatInputCommandInteraction } from 'discord.js';
import type { Command } from '#structures/types.ts';
import { buildDiscordLocalizations, translateForUser } from '#helpers/locales/index.ts';
import { getEmoji } from '#helpers/core/emojis.ts';
import { log } from '#helpers/core/logger.ts';
import { createGenericErrorEmbed } from '#helpers/core/embedHelper.ts';
import {
  accountSection,
  replyWithAccountEmbed,
} from '#helpers/commands/epic/account/accountEmbedHelper.ts';
import {
  fetchHeroicHours,
  type HeroicClassSection,
} from '#helpers/epic/stw/heroicHours.ts';

function quoteLines(lines: string[]): string {
  return lines.map((line) => `> ${line}`).join('\n');
}

function classFallbackTitle(key: HeroicClassSection['key']): string {
  switch (key) {
    case 'soldier':
      return 'Soldiers';
    case 'constructor':
      return 'Constructors';
    case 'outlander':
      return 'Outlanders';
    case 'ninja':
      return 'Ninjas';
  }
}

const command: Command = {
  data: new SlashCommandBuilder()
    .setName('overdrive')
    .setDescription('View official Save the World Heroic Hours schedule and class modifiers')
    .setNameLocalizations(buildDiscordLocalizations('overdrive.cmd.name'))
    .setDescriptionLocalizations(buildDiscordLocalizations('overdrive.cmd.description'))
    .setDMPermission(true) as SlashCommandBuilder,

  auth: false,
  cooldown: 10,

  async execute(interaction: ChatInputCommandInteraction): Promise<void> {
    const userId = interaction.user.id;
    const locale = interaction.locale;
    const client = interaction.client;

    try {
      const data = await fetchHeroicHours();
      if (!data) {
        await replyWithAccountEmbed(interaction, userId, {
          style: 'error',
          title: await translateForUser(userId, 'overdrive.title', undefined, locale),
          description: await translateForUser(userId, 'overdrive.errors.unavailable', undefined, locale),
          footerKey: 'brand',
        });
        return;
      }

      const scheduleTitle = await translateForUser(userId, 'overdrive.sections.schedule', undefined, locale);
      const updatedLabel = await translateForUser(userId, 'overdrive.labels.updated', undefined, locale);
      const alertEmoji = getEmoji(client, 'alert');

      const windowLines = data.nextWindows.map(
        (win, idx) =>
          `**#${idx + 1}** <t:${win.startUnix}:F> – <t:${win.endUnix}:t> (<t:${win.startUnix}:R>)`,
      );

      const sections = [
        await translateForUser(userId, 'overdrive.subtitle', undefined, locale),
        '',
        accountSection(scheduleTitle),
        quoteLines(windowLines),
      ];

      for (const cls of data.classes) {
        const name =
          (await translateForUser(userId, `overdrive.classes.${cls.key}`, undefined, locale)) ||
          classFallbackTitle(cls.key);
        const lines: string[] = [];
        if (cls.bonus) lines.push(cls.bonus);
        if (cls.penalty) lines.push(`${alertEmoji} ${cls.penalty}`);
        if (lines.length > 0) {
          sections.push('', accountSection(name), quoteLines(lines));
        }
      }

      if (data.updatedUnix) {
        sections.push('', `> ${updatedLabel}: <t:${data.updatedUnix}:d>`);
      }

      await replyWithAccountEmbed(interaction, userId, {
        style: 'info',
        title: await translateForUser(userId, 'overdrive.title', undefined, locale),
        description: sections.join('\n'),
        footerKey: 'brand',
      });
    } catch (error: unknown) {
      log.epic.error({ error }, 'Error executing /overdrive');
      const errorEmbed = await createGenericErrorEmbed(error, interaction);
      if (interaction.replied || interaction.deferred) {
        await interaction.editReply({ embeds: [errorEmbed] }).catch(() => null);
      } else {
        await interaction.reply({ embeds: [errorEmbed], ephemeral: true }).catch(() => null);
      }
    }
  },
};

export default command;
