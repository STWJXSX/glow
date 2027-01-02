import {
  PermissionFlagsBits, Routes, escapeMarkdown, type ChatInputCommandInteraction,
  type GuildMember, type Message, type SlashCommandSubcommandsOnlyBuilder,
} from 'discord.js';
import Warning from '#models/ModerationWarning.ts';
import { createEmbed, type EmbedStyle } from '#helpers/core/embedHelper.ts';

export class Refusal extends Error {}

export function addQueries(data: SlashCommandSubcommandsOnlyBuilder) {
  data.addSubcommand(s => s.setName('user').setDescription('Ver la ficha de un miembro')
    .addUserOption(o => o.setName('user').setDescription('Miembro del servidor').setRequired(true)))
    .addSubcommand(s => s.setName('warnings').setDescription('Consultar advertencias activas')
      .addUserOption(o => o.setName('user').setDescription('Usuario de Discord').setRequired(true))
      .addIntegerOption(o => o.setName('page').setDescription('Página de resultados').setMinValue(1).setMaxValue(10000)))
    .addSubcommand(s => s.setName('purge').setDescription('Borrar mensajes entre los últimos 100 del canal sin tocar los fijados')
      .addIntegerOption(o => o.setName('amount').setDescription('Máximo de mensajes que se borrarán').setRequired(true).setMinValue(1).setMaxValue(100))
      .addStringOption(o => o.setName('reason').setDescription('Motivo para el registro de auditoría').setMaxLength(300).setRequired(true))
      .addUserOption(o => o.setName('user').setDescription('Solo mensajes de este usuario'))
      .addBooleanOption(o => o.setName('bots').setDescription('Solo mensajes de bots'))
      .addStringOption(o => o.setName('contains').setDescription('El mensaje debe contener este texto').setMaxLength(100)));
}

type Context = {
  i: ChatInputCommandInteraction<'cached'>;
  authorize: () => Promise<GuildMember>;
  confirm: (body: string) => Promise<boolean>;
  show: (style: EmbedStyle, title: string, body: string) => Promise<unknown>;
  audit: string;
  why: string;
};

const date = (ms: number) => '<t:' + Math.floor(ms / 1000) + ':R>';
const clean = (text: string) => escapeMarkdown(text.replace(/\s+/g, ' '));
const active = (guildId: string, userId: string) => ({ guildId, userId, revokedAt: null });

export async function inspect({ i, authorize, show }: Context) {
  await authorize();
  const id = i.options.getUser('user', true).id;
  const filter = active(i.guild.id, id);
  const total = await Warning.countDocuments(filter);
  if (i.options.getSubcommand() === 'warnings') {
    const page = i.options.getInteger('page') ?? 1;
    const pages = Math.max(1, Math.ceil(total / 5));
    if (page > pages) throw new Refusal('La última página disponible es la ' + pages + '.');
    const rows = await Warning.find(filter).sort({ createdAt: -1 }).skip((page - 1) * 5).limit(5).lean();
    const lines = rows.map(w => '**ID** `' + w._id + '` · ' + date(w.createdAt.getTime()) +
      ' · <@' + w.moderatorId + '>\n' + clean(w.reason));
    await show('success', 'Advertencias · ' + total, '<@' + id + '>  ·  Página ' + page + ' de ' + pages +
      '\n\n' + (lines.join('\n\n') || 'Sin advertencias activas.'));
    return;
  }
  const m = await i.guild.members.fetch({ user: id, force: true });
  const roles = [...m.roles.cache.values()].filter(r => r.id !== i.guild.id).sort((a,b) => b.position - a.position);
  await show('success', 'Ficha de miembro', [
    m + '  ·  **' + clean(m.user.tag) + '**  ·  `' + id + '`',
    '**Cuenta creada**  ' + date(m.user.createdTimestamp),
    '**En Glow Haven**  ' + (m.joinedTimestamp ? date(m.joinedTimestamp) : 'Sin datos'),
    '**Silencio**  ' + (m.isCommunicationDisabled() ? 'Termina ' + date(m.communicationDisabledUntilTimestamp!) : 'Inactivo'),
    '**Advertencias activas**  ' + total,
    '**Roles (' + roles.length + ')**\n' + (roles.slice(0, 30).join(' ') || 'Sin roles') +
      (roles.length > 30 ? ' y ' + (roles.length - 30) + ' más' : ''),
  ].join('\n'));
}

export async function warning({ i, why, confirm, show, authorize }: Context, member: GuildMember) {
  const filter = active(i.guild.id, member.id);
  if (i.options.getSubcommand() === 'unwarn') {
    const key = { ...filter, _id: i.options.getString('id', true).trim() };
    const entry = await Warning.findOne(key);
    if (!entry) throw new Refusal('Este usuario no tiene una advertencia activa con ese ID.');
    if (!await confirm('Retirar la advertencia `' + entry._id + '` de ' + member + '\n' + clean(entry.reason))) return;
    await authorize();
    const result = await Warning.updateOne(key, { $set: { revokedAt: new Date(), revokedBy: i.user.id, revokeReason: why } });
    if (!result.modifiedCount) throw new Refusal('Esa advertencia ya fue retirada.');
    await show('success', 'Advertencia retirada', member + ' · `' + entry._id + '`');
    return;
  }
  const embed = await createEmbed({ style: 'warning', title: 'Glow Haven · Advertencia',
    description: '**Motivo**\n' + clean(why), footer: { text: 'ID · ' + i.id }, timestamp: true });
  await Warning.create({ ...filter, _id: i.id, moderatorId: i.user.id, reason: why });
  const sent = await member.send({ embeds: [embed], allowedMentions: { parse: [] } }).then(() => true, () => false);
  await show(sent ? 'success' : 'warning', 'Advertencia registrada', member + ' · `' + i.id + '`\n' +
    (sent ? 'Mensaje privado enviado.' : 'No se pudo entregar el mensaje privado.'));
}

export async function purge({ i, authorize, confirm, show, audit }: Context) {
  await authorize();
  const channel = i.channel;
  if (!channel || !('bulkDelete' in channel) || !i.appPermissions.has([PermissionFlagsBits.ManageMessages, PermissionFlagsBits.ReadMessageHistory])) {
    throw new Refusal('Glow necesita permisos para leer el historial y gestionar mensajes en este canal.');
  }
  const user = i.options.getUser('user');
  const bots = i.options.getBoolean('bots') === true;
  const raw = i.options.getString('contains');
  const text = raw?.trim().toLowerCase();
  if (raw && !text) throw new Refusal('Escribe un filtro de contenido válido.');
  const matches = (m: Message) => !m.pinned && m.bulkDeletable && (!user || m.author.id === user.id)
    && (!bots || m.author.bot) && (!text || m.content.toLowerCase().includes(text));
  const recent = async () => (await channel.messages.fetch({ limit: 100, cache: false })).filter(matches);
  const ids = (await recent()).first(i.options.getInteger('amount', true)).map(m => m.id);
  if (!ids.length) throw new Refusal('Sin coincidencias entre los últimos 100 mensajes. Se omiten fijados y mensajes de 14 días o más.');
  const filters = [user?.toString(), bots && 'Solo bots', text && 'Contiene «' + clean(text) + '»'].filter(Boolean);
  if (!await confirm('Borrar **' + ids.length + '** mensajes en ' + channel + ' de forma permanente.\n' + filters.join(' · '))) return;
  await authorize();
  // Never substitute new messages for deleted, edited or newly pinned ones.
  const current = await recent();
  const selected = ids.filter(id => current.has(id));
  if (!selected.length) throw new Refusal('Los mensajes seleccionados ya no cumplen los criterios.');
  if (selected.length === 1) await i.client.rest.delete(Routes.channelMessage(channel.id, selected[0]), { reason: audit });
  else await i.client.rest.post(Routes.channelBulkDelete(channel.id), { body: { messages: selected }, reason: audit });
  await show('success', 'Limpieza completada', channel + ' · **' + selected.length + '** mensajes eliminados.');
}
