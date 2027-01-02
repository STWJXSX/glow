import { SlashCommandBuilder } from 'discord.js';
import type { Command } from '#structures/types.ts';
import { callCore } from '#api/glowCore.ts';
import UsuarioInfo from '#models/UsuarioInfo.ts';
import { buildDiscordLocalizations, buildLocalizedChoices, getUserLanguage } from '#helpers/locales/index.ts';
import { getEmoji } from '#helpers/core/emojis.ts';
import { replyEpicCredentialError, replyWithEpicEmbed } from '#helpers/commands/epic/epicEmbedHelper.ts';
import { readVenturesCatalog, type VentureProfile } from '#helpers/commands/stw/ventures.ts';
import { planRoute } from '#helpers/commands/stw/ventureRoute.ts';
import { readVentureMap, routeTranslator, routeView } from '#helpers/commands/stw/ventureRouteView.ts';

const cmd = 'route.cmd.';
const NOTES = new Set(['match', 'rotation', 'inactive', 'disabled', 'none']);

const command: Command = {
  data: new SlashCommandBuilder()
    .setName('route').setNameLocalizations(buildDiscordLocalizations(cmd + 'name'))
    .setDescription('Find the next Ventures mission for your quests and unclaimed XP')
    .setDescriptionLocalizations(buildDiscordLocalizations(cmd + 'description'))
    .addStringOption(o => o.setName('priority').setNameLocalizations(buildDiscordLocalizations(cmd + 'priority.name'))
      .setDescription('What should the route prioritize?')
      .setDescriptionLocalizations(buildDiscordLocalizations(cmd + 'priority.description'))
      .addChoices(...buildLocalizedChoices('route.cmd', [{ value: 'quests' }, { value: 'xp' }])))
    .addIntegerOption(o => o.setName('power').setNameLocalizations(buildDiscordLocalizations(cmd + 'power.name'))
      .setDescription('Your Ventures power if the estimate differs from the game')
      .setDescriptionLocalizations(buildDiscordLocalizations(cmd + 'power.description'))
      .setMinValue(1).setMaxValue(225))
    .addStringOption(o => o.setName('notify').setNameLocalizations(buildDiscordLocalizations(cmd + 'notify.name'))
      .setDescription('Optional one-time DM or cancel your existing reminder')
      .setDescriptionLocalizations(buildDiscordLocalizations(cmd + 'notify.description'))
      .addChoices(...buildLocalizedChoices('route.cmd', [{ value: 'match' }, { value: 'rotation' }, { value: 'off' }]))),
  auth: true,
  deferEphemeral: true,
  cooldown: 8,
  async execute(interaction) {
    const id = interaction.user.id;
    const language = await getUserLanguage(id, interaction.locale);
    const t = routeTranslator(language);
    const notify = interaction.options.getString('notify');
    const mode = interaction.options.getString('priority') === 'xp' ? 'xp' : 'quests';
    const power = interaction.options.getInteger('power') ?? undefined;
    const warning = getEmoji(interaction.client, 'warning');
    const reply = (description: string, title?: string, failed = false) => replyWithEpicEmbed(interaction, id,
      { title, description, style: failed ? 'error' : 'info', footerText: 'GLOW' }, { ephemeral: !interaction.ephemeral });
    if (notify === 'off') {
      const cancelled = await callCore('ventures.notify', { id, notify }).then(() => true, () => false);
      if (cancelled) return reply(t('cancelled'));
      return reply(t('cancelFailed'), undefined, true);
    }
    const user = await UsuarioInfo.findOne({ id });
    const main = user?.deviceAuths.find(d => d.cuentaMain);
    if (!main) return replyEpicCredentialError(interaction, id, user?.deviceAuths.length ? 'noMain' : 'noCuenta');
    const { accountId, accessToken } = main;
    try {
      const [catalog, profile, map] = await Promise.all([
        readVenturesCatalog(),
        callCore<VentureProfile>('ventures.view', { accountId, accessToken, language }),
        readVentureMap(language),
      ]);
      const plan = planRoute(catalog, profile, map, mode, power, Date.now());
      const view = routeView(plan, catalog, language, warning, getEmoji(interaction.client, 'ventures'));
      if (notify) {
        const status = !plan.power || (notify === 'rotation' && !plan.blocked.length) ? 'none' :
          await callCore<string>('ventures.notify', {
            id, accountId, language, mode, notify, power, event: profile.event, xp: profile.xp,
            nextRefresh: map.nextRefresh, endsAt: profile.endsAt,
            goals: (notify === 'rotation' ? plan.blocked : plan.pending).map(g => ({ key: g.objective.key, count: g.count })),
          }).catch(() => 'error');
        const ok = status === notify;
        view.description += '\n\n' + (ok ? '' : warning + ' ') + t('note.' + (NOTES.has(status) ? status : 'error'));
      }
      await reply(view.description.slice(0, 4096), view.title);
    } catch {
      await reply(t('unavailable'), undefined, true);
    }
  },
};

export default command;
