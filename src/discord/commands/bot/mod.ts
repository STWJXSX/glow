import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, ComponentType, SlashCommandBuilder,
  escapeMarkdown, type ChatInputCommandInteraction, type GuildMember, type SlashCommandSubcommandBuilder,
} from 'discord.js';
import type { Command } from '#structures/types.ts';
import { createEmbed, type EmbedStyle } from '#helpers/core/embedHelper.ts';
import { getEmoji } from '#helpers/core/emojis.ts';
import { canAssign, canTarget, isStaff, needsChange } from '#helpers/discord/moderation.ts';

import { Refusal, addQueries, inspect, warning, purge } from '#helpers/discord/modActions.ts';

const roles = {
  add: 'Añadir un rol a un miembro',
  remove: 'Quitar un rol a un miembro',
  'add-all': 'Añadir un rol a todos los miembros elegibles, excepto bots',
  'remove-all': 'Quitar un rol a todos los miembros elegibles, excepto bots',
};
const actions = {
  warn: 'Registrar una advertencia y notificar al miembro por mensaje privado',
  unwarn: 'Retirar una advertencia por ID',
  softban: 'Expulsar y borrar mensajes recientes permitiendo volver al servidor',
  ban: 'Banear a un miembro',
  unban: 'Retirar un baneo por ID',
  kick: 'Expulsar a un miembro',
  mute: 'Silenciar temporalmente a un miembro',
  unmute: 'Retirar el silencio de un miembro',
};
function user(sub: SlashCommandSubcommandBuilder) {
  return sub.addUserOption(o => o.setName('user').setDescription('Miembro del servidor').setRequired(true));
}
function reason(sub: SlashCommandSubcommandBuilder) {
  return sub.addStringOption(o => o.setName('reason').setDescription('Motivo para el registro de auditoría')
    .setMaxLength(300).setRequired(true));
}

const data = new SlashCommandBuilder().setName('mod').setDescription('Moderación de Glow Haven')
  .setDefaultMemberPermissions(0n)
  .addSubcommandGroup(group => {
    group.setName('role').setDescription('Gestionar roles de miembros');
    for (const [name, description] of Object.entries(roles)) {
      group.addSubcommand(sub => {
        sub.setName(name).setDescription(description);
        if (!name.endsWith('-all')) user(sub);
        sub.addRoleOption(o => o.setName('role').setDescription('Rol que quieres modificar').setRequired(true));
        return reason(sub);
      });
    }
    return group;
  });
for (const [name, description] of Object.entries(actions)) {
  data.addSubcommand(sub => {
    sub.setName(name).setDescription(description);
    if (name === 'unban') {
      sub.addStringOption(o => o.setName('id').setDescription('ID de Discord del usuario baneado').setRequired(true));
    } else user(sub);
    if (name === 'unwarn') sub.addStringOption(o => o.setName('id')
      .setDescription('ID de la advertencia de /mod warnings').setRequired(true));
    if (name === 'softban') return reason(sub).addIntegerOption(o => o.setName('hours')
      .setDescription('Horas de mensajes que se borrarán en el servidor (24 por defecto)').setMinValue(1).setMaxValue(168));
    if (name === 'mute') sub.addIntegerOption(o => o.setName('minutes')
      .setDescription('Duración en minutos, hasta 28 días').setMinValue(1).setMaxValue(40320).setRequired(true));
    return reason(sub);
  });
}

const active = new Set<string>();
addQueries(data);

async function execute(i: ChatInputCommandInteraction) {
  if (!i.inCachedGuild()) return;
  const guild = i.guild;
  const op = i.options.getSubcommand();
  const role = i.options.getRole('role');
  const label = '/mod ' + (role ? 'role ' : '') + op;
  const why = i.options.getString('reason')?.trim() ?? '';
  const audit = label + ' · ' + i.user.id + ' · ' + why;
  const details = '\n-# Motivo · ' + escapeMarkdown(why.replace(/\s+/g, ' '));
  const buttons = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId('mod:yes').setLabel('Confirmar').setStyle(ButtonStyle.Danger),
    new ButtonBuilder().setCustomId('mod:no').setLabel('Cancelar').setStyle(ButtonStyle.Secondary),
  );
  async function show(style: EmbedStyle, title: string, body: string, ask = false) {
    const icon = getEmoji(i.client, style === 'info' ? 'loading' : style === 'warning' ? 'alert' : style);
    const embed = await createEmbed({
      interaction: i, style, title: icon + ' ' + title, description: body,
      footer: { text: 'Glow Haven  •  ' + label }, timestamp: true,
    });
    return i.editReply({ embeds: [embed], components: ask ? [buttons] : [], allowedMentions: { parse: [] } });
  }
  async function confirm(body: string) {
    const message = await show('warning', 'Confirmar acción', body + details + '\n-# Caduca en 45 segundos.', true);
    const click = await message.awaitMessageComponent({
      componentType: ComponentType.Button, time: 45000,
      filter: b => b.user.id === i.user.id && ['mod:yes', 'mod:no'].includes(b.customId),
    }).catch(() => null);
    if (click) await click.deferUpdate();
    if (click?.customId !== 'mod:yes') {
      await show('warning', click ? 'Acción cancelada' : 'Confirmación caducada', 'No se ha aplicado ningún cambio.');
      return false;
    }
    return true;
  }
  async function authorize() {
    const actor = await guild.members.fetch({ user: i.user.id, force: true });
    if (!isStaff(actor)) throw new Refusal('Solo Glow Staff puede usar este comando.');
    if (role && !canAssign(actor, role)) throw new Refusal('El rol está protegido o fuera de la jerarquía permitida.');
    return actor;
  }
  async function target() {
    const actor = await authorize();
    const member = await guild.members.fetch({ user: i.options.getUser('user', true).id, force: true });
    if (!canTarget(actor, member)) throw new Refusal('No puedes moderar a este miembro.');
    return member;
  }
  const add = op === 'add' || op === 'add-all';
  async function change(member: GuildMember) {
    if (!role) throw new Refusal('Selecciona un rol.');
    if (add) await member.roles.add(role.id, audit);
    else await member.roles.remove(role.id, audit);
  }

  let changed = 0;
  let failed = 0;
  let locked = false;
  try {
    const context = { i, authorize, show, confirm, audit, why };
    if (op === 'user' || op === 'warnings') return await inspect(context);
    if (!why) throw new Refusal('Escribe un motivo.');
    if (op === 'purge') return await purge(context);
    if (op === 'warn' || op === 'unwarn') return await warning(context, await target());
    if (role && op.endsWith('-all')) {
      const actor = await authorize();
      if (active.has(guild.id)) throw new Refusal('Ya hay una operación masiva en curso.');
      active.add(guild.id);
      locked = true;
      const ids: string[] = [];
      let after: string | undefined;
      // REST pagination avoids depending on the bot's limited guild member cache.
      for (;;) {
        const page = await guild.members.list({ limit: 1000, after, cache: false });
        for (const m of page.values()) if (needsChange(actor, m, role.id, add)) ids.push(m.id);
        if (page.size < 1000) break;
        after = page.lastKey();
      }
      if (!ids.length) throw new Refusal('Ningún miembro elegible necesita este cambio.');
      const summary = (add ? 'Añadir ' : 'Quitar ') + role + ' a **' + ids.length + '** miembros.';
      if (!await confirm(summary + '\nSe excluyen bots, moderadores protegidos y miembros sin cambios.')) return;
      let lastUpdate = 0;
      for (let n = 0; n < ids.length; n += 25) {
        if (Date.now() - i.createdTimestamp > 780000) throw new Refusal('Tiempo agotado. Repite el comando para continuar.');
        const staff = await authorize();
        if (Date.now() - lastUpdate > 10000) {
          await show('info', 'Actualizando roles', summary + '\nRevisados **' + n + ' / ' + ids.length + '**');
          lastUpdate = Date.now();
        }
        const batch = ids.slice(n, n + 25);
        for (let j = 0; j < batch.length; j += 3) {
          await Promise.all(batch.slice(j, j + 3).map(async id => {
            try {
              const m = await guild.members.fetch({ user: id, force: true, cache: false });
              if (!needsChange(staff, m, role.id, add)) return;
              await change(m);
              changed++;
            } catch { failed++; }
          }));
          if (failed >= 10 && !changed) throw new Refusal('Comprueba los permisos del bot antes de reintentar.');
        }
      }
      await show(failed ? 'warning' : 'success', 'Operación finalizada',
        role + ' · **' + changed + '** cambios · **' + failed + '** errores · **' +
        (ids.length - changed - failed) + '** omitidos' + details);
      return;
    }
    if (op === 'unban') {
      await authorize();
      const id = i.options.getString('id', true);
      if (!/^\d{17,20}$/.test(id)) throw new Refusal('Introduce un ID de Discord válido.');
      const ban = await guild.bans.fetch(id);
      if (!await confirm('Retirar el baneo de **' + escapeMarkdown(ban.user.tag) + '** (' + id + ').')) return;
      await authorize();
      await guild.members.unban(id, audit);
      await show('success', 'Baneo retirado', '<@' + id + '>' + details);
      return;
    }
    let member = await target();
    let result: string;
    if (role) {
      if (member.roles.cache.has(role.id) === add) throw new Refusal('El miembro ya está en el estado solicitado.');
      await change(member);
      result = (add ? 'Rol añadido' : 'Rol retirado');
    } else if (op === 'softban') {
      const hours = i.options.getInteger('hours') ?? 24;
      if (!await confirm('Expulsar a ' + member + ' y borrar sus mensajes de las últimas **' + hours +
        ' h** en todo el servidor. El baneo se retirará inmediatamente.')) return;
      member = await target();
      await member.ban({ reason: audit, deleteMessageSeconds: hours * 3600 });
      try {
        await guild.members.unban(member.id, audit);
      } catch {
        throw new Refusal('Baneo aplicado. No se pudo confirmar su retirada. Comprueba el estado de ' +
          member.id + ' y usa `/mod unban` si sigue baneado.');
      }
      result = 'Softban completado · ' + hours + ' h de historial';
    } else if (op === 'ban' || op === 'kick') {
      if (!await confirm((op === 'ban' ? 'Banear a ' : 'Expulsar a ') + member + ' (' + member.id + ').')) return;
      member = await target();
      if (op === 'ban') await member.ban({ reason: audit, deleteMessageSeconds: 0 });
      else await member.kick(audit);
      result = op === 'ban' ? 'Miembro baneado' : 'Miembro expulsado';
    } else if (op === 'mute' || op === 'unmute') {
      const minutes = op === 'mute' ? i.options.getInteger('minutes', true) : null;
      await member.timeout(minutes ? minutes * 60000 : null, audit);
      result = minutes ? 'Silencio aplicado · ' + minutes + ' min' : 'Silencio retirado';
    } else throw new Refusal('Acción no disponible.');
    await show('success', result, member.toString() + (role ? '  ·  ' + role : '') + details);
  } catch (error) {
    const message = error instanceof Refusal ? error.message : 'Comprueba el usuario, el rol y los permisos de Glow en Discord.';
    await show('error', 'Operación interrumpida', message + (locked ? '\nCambios: ' + changed + ' · Errores: ' + failed : ''));
  } finally {
    if (locked) active.delete(guild.id);
  }
}

export default { data, execute, devOnly: true, devAccess: 'staff', deferEphemeral: true } satisfies Command;
