import type { ChatInputCommandInteraction, SlashCommandStringOption } from 'discord.js';
import { isLockerFormat, type LockerFormat } from '#managers/images/br/locker/lockerFormat.ts';

export function lockerFormatOption(option: SlashCommandStringOption) {
  return option.setName('format')
    .setDescription('BR locker image format. Defaults to automatic static images.')
    .setDescriptionLocalizations({ 'es-ES': 'Formato de la taquilla de BR. Por defecto se envían imágenes estáticas.' })
    .addChoices(
      { name: 'Auto', value: 'auto' },
      { name: 'WebP', value: 'webp' },
      { name: 'JPEG', value: 'jpeg' },
      { name: 'Animated WebP', name_localizations: { 'es-ES': 'WebP animado' }, value: 'animated-webp' },
    );
}

export function readLockerFormat(interaction: ChatInputCommandInteraction): LockerFormat {
  const format = interaction.options.getString('format');
  return isLockerFormat(format) ? format : 'auto';
}
