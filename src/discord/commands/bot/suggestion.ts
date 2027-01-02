import { SlashCommandBuilder } from 'discord.js';
import type { Command } from '#structures/types.ts';
import { buildDiscordLocalizations } from '#helpers/locales/index.ts';
import { showForm } from '#helpers/discord/feedback/ui.ts';

const command: Command = {
  data: new SlashCommandBuilder()
    .setName('suggestion')
    .setDescription('Submit a suggestion for the bot')
    .setNameLocalizations(buildDiscordLocalizations('suggestion.cmd.name'))
    .setDescriptionLocalizations(buildDiscordLocalizations('suggestion.cmd._1'))
    .setDMPermission(true),

  nodefer: true,
  cooldown: 30,

  async execute(interaction) {
    await showForm(interaction, 'suggestion');
  },
};
export default command;
