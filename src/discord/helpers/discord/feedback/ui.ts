import {
  type APISectionComponent,
  ModalBuilder,
  LabelBuilder,
  TextInputBuilder,
  FileUploadBuilder,
  MessageFlags,
  type ChatInputCommandInteraction,
  type ButtonInteraction,
} from 'discord.js';
import type { IFeedback, FeedbackType } from '#models/Feedback.ts';
import { getUserLanguage, translate } from '#helpers/locales/index.ts';
import { allowed, priorities } from './trello.ts';

export function field(id: string, label: string, max: number, required = true, value = '') {
  const input = new TextInputBuilder()
    .setCustomId(id)
    .setStyle(max > 120 ? 2 : 1)
    .setRequired(required)
    .setMaxLength(max);
  if (value) input.setValue(value.slice(0, max));
  return new LabelBuilder().setLabel(label.slice(0, 45)).setTextInputComponent(input);
}
export async function showForm(i: ChatInputCommandInteraction | ButtonInteraction, type: FeedbackType) {
  const lang = await getUserLanguage(i.user.id, i.locale);
  return i.showModal(form(type, lang));
}
export function form(type: FeedbackType, lang: Awaited<ReturnType<typeof getUserLanguage>>) {
  const es = lang.startsWith('es');
  const bug = type === 'bugreport';
  const [heading, title, desc] = ['modalTitle', 'fieldTitle', 'fieldDescription'].map((k) =>
    translate(type + '.' + k, lang),
  );
  return new ModalBuilder()
    .setCustomId('fb:submit:' + type)
    .setTitle(heading.slice(0, 45))
    .addLabelComponents(
      field('title', title, 90).setDescription(
        es
          ? 'Foro y Trello públicos. No incluyas datos privados.'
          : 'Public forum and Trello. Do not include private data.',
      ),
      field('feature', es ? 'Comando o función' : 'Command or feature', 90, false),
      field('description', desc, 1050),
      field(
        'details',
        bug ? (es ? 'Pasos para reproducir' : 'Steps to reproduce') : es ? '¿Qué mejoraría?' : 'Expected benefit',
        550,
        false,
      ),
      new LabelBuilder()
        .setLabel(es ? 'Capturas públicas' : 'Public screenshots')
        .setDescription('PNG, JPEG, WebP · 3 × 8 MB')
        .setFileUploadComponent(
          new FileUploadBuilder().setCustomId('images').setRequired(false).setMinValues(0).setMaxValues(3),
        ),
    );
}
export const button = (label: string, id: string, style = 2) => ({
  type: 2 as const,
  label,
  style,
  custom_id: 'fb:' + id,
});
export const link = (label: string, url: string) => ({ type: 2 as const, style: 5 as const, label, url });
export const row = (...components: any[]) => ({ type: 1 as const, components });
export const text = (content: string) => ({ type: 10 as const, content });
export function box(content: string | APISectionComponent, ...rows: any[]) {
  return {
    flags: MessageFlags.IsComponentsV2 as const,
    allowedMentions: { parse: [] },
    components: [
      {
        type: 17 as const,
        accent_color: 0x7289da,
        components: [typeof content === 'string' ? text(content) : content, ...rows],
      },
    ],
  };
}
const stages = {
  pending: ['Pending review', 0x94a3b8],
  accepted: ['Accepted', 0x36b37e],
  investigating: ['Investigating', 0xf5a524],
  found: ['Cause identified', 0x38bdf8],
  planned: ['Planned', 0x818cf8],
  progress: ['In progress', 0x3b82f6],
  testing: ['Testing', 0xa78bfa],
  release: ['Ready for release', 0x14b8a6],
  resolved: ['Resolved', 0x22c55e],
  rejected: ['Closed', 0x94a3b8],
  duplicate: ['Duplicate', 0x94a3b8],
} as const;
const divider = { type: 14 as const, spacing: 1, divider: true };
const short = (s: string, n: number) => {
  const value = s.replace(/\s+/g, ' ').trim();
  return value.length > n ? value.slice(0, n - 1) + '…' : value;
};
const vote = (f: IFeedback, style = 2) =>
  button(
    (f.type === 'bugreport' ? 'Me too' : 'Upvote') + (f.votes.length ? ' · ' + f.votes.length : ''),
    'vote:' + f.messageId,
    style,
  );
function quoteDescription(description: string) {
  const lines = description
    .trim()
    .replace(/\r/g, '')
    .replace(/([\\*_])/g, '\\$1')
    .split('\n');
  const formatted = lines.map((line) => (line.trim() ? '> *' + line.trim() + '*' : '>')).join('\n');
  return formatted.length > 2000 ? '> *' + short(lines.join(' '), 1950) + '*' : formatted;
}
type Branding = {
  avatar: string;
  author: string;
  owner: string;
  authorName: string;
  ownerName: string;
  ownerId: string;
};
function roleIcon(icon: string) {
  const match = icon.match(/^<:([a-zA-Z0-9_]+):(\d+)>$/);
  return match ? { emoji: { name: match[1], id: match[2] } } : {};
}
function profile(id: string, label: string, icon: string) {
  return { ...link(label, 'https://discord.com/users/' + id), ...roleIcon(icon) };
}
function glowHeader(header: string, avatar?: string): string | APISectionComponent {
  if (!avatar) return header;
  return {
    type: 9,
    components: [text(header)],
    accessory: { type: 11, media: { url: avatar }, description: 'Glow' },
  };
}
export function panel(f: IFeedback, similar: string[], branding?: Branding) {
  const bug = f.type === 'bugreport';
  const [status, color] = stages[f.status];
  const author = branding?.author || '';
  const owner = branding?.owner || '';
  const legend = author && owner ? '-# ' + author + ' Post author   ·   ' + owner + ' Bot owner' : '';
  const header = [
    '## ' + (!bug && f.status === 'resolved' ? 'Implemented' : status),
    '**' +
      short(f.titleEn || f.title, 130) +
      '**' +
      (['High', 'Critical'].includes(f.priority) ? '  ·  ' + f.priority + ' priority' : ''),
    quoteDescription(f.descriptionEn || f.description || ''),
  ].join('\n');
  const details = [
    f.status === 'pending' && !f.infoRequested && (owner || 'Bot owner') + '  Review needed',
    f.note &&
      (f.infoRequested
        ? (author || 'Post author') + ' **Reply in this thread**'
        : (owner || 'Bot owner') + ' **Update**') +
        '\n' +
        f.note.slice(0, 400),
    f.workaround && '**Workaround**\n' + f.workaround.slice(0, 300),
    similar.length && 'Similar reports · ' + similar.join(', '),
    f.held ? 'Public sync awaiting review' : !f.trelloCardUrl ? 'Trello sync pending' : '',
    f.attachmentIds.length && 'Files: ' + f.attachmentIds.length,
    f.trelloCardUrl && '[View on Trello](' + f.trelloCardUrl + ')',
  ]
    .filter(Boolean)
    .join('\n');
  const payload = box(
    glowHeader(header, branding?.avatar),
    ...(details ? [text(details)] : []),
    divider,
    ...(branding
      ? [row(profile(f.userId, branding.authorName, author), profile(branding.ownerId, branding.ownerName, owner))]
      : []),
    row(vote(f, 1), button('Notifications', 'follow:' + f.messageId), {
      ...button('Manage', 'manage:' + f.messageId),
      ...roleIcon(owner),
    }),
    text(legend || '-# Post author · Bot owner'),
  );
  payload.components[0].accent_color = color;
  return payload;
}
export function notifications(f: IFeedback, user: string, es: boolean) {
  const author = f.userId === user;
  const on = f.followers.includes(user);
  const content = author
    ? es
      ? 'Como autor, recibirás por privado los cambios de estado.'
      : 'As the author, you automatically receive status updates by DM.'
    : on
      ? es
        ? 'Avisos activados. Recibirás por privado los cambios de estado de este reporte.'
        : 'Notifications are on. Glow will DM you when this report changes status.'
      : es
        ? 'Avisos desactivados. Puedes recibir por privado los cambios de estado de este reporte.'
        : 'Notifications are off. Get a DM when this report changes status.';
  return {
    content,
    components: author
      ? []
      : [
          row(
            button(
              on
                ? es
                  ? 'Desactivar avisos'
                  : 'Turn off notifications'
                : es
                  ? 'Activar avisos'
                  : 'Turn on notifications',
              (on ? 'mute:' : 'subscribe:') + f.messageId,
              on ? 2 : 1,
            ),
          ),
        ],
  };
}
export function issuePages(
  active: IFeedback[],
  recent: IFeedback[],
  guild: string,
  avatar: string,
  board?: string,
) {
  const groups = new Map<string, IFeedback[]>();
  for (const f of [...active, ...recent]) {
    const label = stages[f.status][0];
    if (!groups.has(label)) groups.set(label, []);
    groups.get(label)!.push(f);
  }
  const list = [...groups.values()].flat();
  const pages = Math.max(1, Math.ceil(list.length / 6));
  return Array.from({ length: pages }, (_, page) => {
    const entries = list.slice(page * 6, page * 6 + 6).map((f, i, items) => {
      const url = 'https://discord.com/channels/' + guild + '/' + f.channelId;
      const title = short(f.titleEn || f.title, 85).replace(/[\[\]\\*_`~]/g, '');
      const header = items[i - 1]?.status !== f.status ? '### ' + stages[f.status][0] + '\n' : '';
      const summary = short(f.descriptionEn || f.description, 115);
      const body =
        header +
        '**[' +
        title +
        '](' +
        url +
        ')**' +
        (['Critical', 'High'].includes(f.priority) ? ' · ' + f.priority + ' priority' : '') +
        (summary && summary !== title ? '\n' + quoteDescription(summary) : '') +
        (f.workaround ? '\n**Workaround** · ' + short(f.workaround, 100) : '');
      return text(body);
    });
    const counts = active.length ? active.length + ' active' : 'No active issues';
    const header =
      '## 👾 Glow · Known Issues\n-# ' +
      counts +
      (recent.length ? '  ·  ' + recent.length + ' resolved this week' : '') +
      (pages > 1 ? '  ·  ' + (page + 1) + '/' + pages : '');
    return box(
      glowHeader(header, avatar),
      divider,
      ...entries,
      ...(entries.length ? [divider] : []),
      row(
        button('Report a bug', 'new:bugreport', 1),
        button('Suggest a feature', 'new:suggestion'),
        ...(board ? [link('Trello', board)] : []),
      ),
    );
  });
}
export function manage(f: IFeedback) {
  const options = [
    ...allowed(f),
    ...priorities,
    'edit',
    'info',
    'publish',
    'images',
    ...(f.type === 'bugreport' ? ['show', 'hide'] : []),
  ];
  const names: Record<string, string> = {
    pending: 'Reopen / pending',
    progress: 'In progress',
    release: 'Pending release',
    edit: 'Edit public summary and workaround',
    info: 'Request information',
    publish: 'Approve public text',
    images: 'Approve public screenshots and text',
    show: 'Show in Known Issues',
    hide: 'Hide from Known Issues',
  };
  return row({
    type: 3,
    custom_id: 'fb:change:' + f.messageId,
    placeholder: 'Manage this report',
    options: options.map((value) => ({
      value,
      label:
        names[value] ??
        (priorities.includes(value) ? 'Priority · ' + value : value[0].toUpperCase() + value.slice(1)),
    })),
  });
}
