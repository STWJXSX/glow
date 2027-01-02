import { SlashCommandBuilder } from 'discord.js';
import type { Command } from '#structures/types.ts';
import { buildDiscordLocalizations } from '#helpers/locales/index.ts';
import { showForm } from '#helpers/discord/feedback/ui.ts';

const command: Command = {
  data: new SlashCommandBuilder()
    .setName('report')
    .setDescription('Report issues with the bot')
    .setNameLocalizations(buildDiscordLocalizations('report.cmd.name'))
    .setDescriptionLocalizations(buildDiscordLocalizations('report.cmd._1'))
    .setDMPermission(true)
    .addSubcommand((sub) =>
      sub
        .setName('bugs')
        .setDescription('Report a bug')
        .setNameLocalizations(buildDiscordLocalizations('report.cmd.bugs.name'))
        .setDescriptionLocalizations(buildDiscordLocalizations('report.cmd.bugs._1')),
    ) as SlashCommandBuilder,

  nodefer: true,
  cooldown: 30,

  async execute(interaction) {
    await showForm(interaction, 'bugreport');
  },
};
export default command;
