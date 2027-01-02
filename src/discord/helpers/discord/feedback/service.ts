import { type Attachment, type ThreadChannel, type ForumChannel, type Client } from 'discord.js';
import sharp from 'sharp';
import Feedback, { type IFeedback, type FeedbackType } from '#models/Feedback.ts';
import { ensureTags, FEEDBACK_FORUM_ID, tagIds } from './feedbackForum.ts';
import { box, row, button } from './ui.ts';
import { publicText } from './trello.ts';
import { translateForUser } from '#helpers/locales/index.ts';

export const developer = (id: string) => process.env.DEVELOPER_IDS?.split(',').some((v) => v.trim() === id);
export const reference = (type: FeedbackType, id: string) =>
  (type === 'bugreport' ? 'BUG-' : 'SUG-') + BigInt(id).toString(36).toUpperCase();
export const closed = (status: string) => ['rejected', 'resolved', 'duplicate'].includes(status);
export async function images(attachments: Attachment[]) {
  const files = new Map<string, Buffer>();
  if (attachments.length > 3) throw Error('Image limit');
  for (const a of attachments) {
    const url = new URL(a.url);
    if (
      url.protocol !== 'https:' ||
      url.hostname !== 'cdn.discordapp.com' ||
      a.size > 8388608 ||
      !/^image\/(png|jpeg|webp)$/.test(a.contentType ?? '')
    )
      throw Error('Invalid image');
    const res = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(12000) });
    if (!res.ok || Number(res.headers.get('content-length')) !== a.size) throw Error('Image unavailable');
    const bytes = Buffer.from(await res.arrayBuffer());
    const image = sharp(bytes, { limitInputPixels: 24000000 });
    if (!['png', 'jpeg', 'webp'].includes((await image.metadata()).format ?? '')) throw Error('Invalid image');
    files.set(
      a.id + '.webp',
      await image
        .rotate()
        .resize({ width: 1920, height: 1920, fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 86 })
        .toBuffer(),
    );
  }
  return files;
}
async function translate(value: string) {
  try {
    const res = await fetch(
      'https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=en&dt=t&q=' +
        encodeURIComponent(value),
      { signal: AbortSignal.timeout(6000) },
    );
    const data = (await res.json()) as any;
    return { value: data[0].map((s: string[]) => s[0]).join('') || value, lang: data[2] || 'en' };
  } catch {
    return { value, lang: 'und' };
  }
}
export async function translateRecord(f: IFeedback) {
  const [title, desc] = await Promise.all([translate(f.title), translate(f.description)]);
  return { titleEn: title.value, descriptionEn: desc.value, originalLang: desc.lang };
}
export async function register(
  thread: ThreadChannel,
  type: FeedbackType,
  title: string,
  description: string,
  userId: string,
  origin: string,
  attachmentIds: string[] = [],
) {
  const id = thread.id;
  const held = [title, description].some((v) => publicText(v) !== v);
  return Feedback.findOneAndUpdate(
    { messageId: id },
    {
      $setOnInsert: {
        messageId: id,
        channelId: id,
        type,
        userId,
        origin,
        title,
        description,
        held,
        attachmentIds,
        shareImages: origin !== 'forum',
        ref: reference(type, id),
        nextSync: new Date(),
        createdAt: thread.createdAt,
      },
    },
    { upsert: true, new: true },
  );
}
export async function post(
  forum: ForumChannel,
  type: FeedbackType,
  title: string,
  description: string,
  author: string,
  origin: string,
  files: Map<string, Buffer>,
) {
  const tags = await ensureTags(forum);
  const thread = await forum.threads.create({
    name: ((type === 'bugreport' ? '[Bug] ' : '[Suggestion] ') + title).slice(0, 100),
    appliedTags: tagIds(tags, type, 'pending'),
    message: {
      content: '**' + title + '** · <@' + author + '>\n' + description,
      allowedMentions: { parse: [] },
      files: Array.from(files, ([name, attachment]) => ({ name, attachment })),
    },
  });
  const f = await register(thread, type, title, description, author, origin);
  await thread.members.add(author).catch(() => {});
  return f;
}
export async function ingest(t: ThreadChannel, choice?: FeedbackType) {
  if (t.parentId !== FEEDBACK_FORUM_ID || t.parent?.isThreadOnly() !== true) return;
  const existing = await Feedback.findOne({ messageId: t.id });
  if (existing) {
    if (!existing.ref)
      await Feedback.updateOne(
        { _id: existing._id },
        {
          $set: {
            ref: reference(existing.type, t.id),
            origin: 'legacy',
            held: true,
            nextSync: new Date(),
            revision: 0,
          },
        },
      );
    return;
  }
  const start = await t.fetchStarterMessage({ force: true });
  if (!start) return;
  if (start.author.bot) {
    // Recover a command post if the process stopped between Discord and Mongo.
    const match = start.content.match(/^\*\*(.+)\*\* · <@(\d+)>\n([\s\S]+)$/);
    if (start.author.id === t.client.user.id && match && /^\[(Bug|Suggestion)\] /.test(t.name))
      await register(
        t,
        t.name.startsWith('[Bug]') ? 'bugreport' : 'suggestion',
        match[1],
        match[3],
        match[2],
        'recovered',
        [...start.attachments.keys()],
      );
    return;
  }
  const types = t.parent.availableTags.filter(
    (tag) => t.appliedTags.includes(tag.id) && ['Bug', 'Suggestion'].includes(tag.name),
  );
  const category = choice ?? (types.length === 1 ? (types[0].name === 'Bug' ? 'bugreport' : 'suggestion') : null);
  if (!category || !start.content.trim()) {
    if (t.archived) return;
    const recent = await t.messages.fetch({ limit: 25 });
    if (
      !recent.some((m) => m.author.id === t.client.user.id && JSON.stringify(m.components).includes('fb:choose'))
    )
      await t.send(
        box(
          'Add a description to your original post and choose a category. Text is public on Trello.',
          row(button('Bug', 'chooseBug:' + t.id), button('Suggestion', 'chooseSuggestion:' + t.id)),
        ),
      );
    return;
  }
  return register(t, category, t.name, start.content, start.author.id, 'forum', [...start.attachments.keys()]);
}
export async function change(client: Client, f: IFeedback, patch: Record<string, unknown>, notify = false) {
  const updated = await Feedback.findOneAndUpdate(
    { _id: f._id, revision: f.revision },
    {
      $set: {
        ...patch,
        nextSync: new Date(),
        attempts: 0,
        ...(patch.status
          ? {
              infoRequested: false,
              note: patch.note ?? '',
              closedAt: closed(String(patch.status)) ? new Date() : null,
            }
          : {}),
      },
      $inc: { revision: 1 },
    },
    { new: true },
  );
  if (!updated) throw Error('Conflict');
  if (notify) void sendUpdates(client, updated).catch(() => {});
  return updated;
}
async function sendUpdates(client: Client, f: IFeedback) {
  const prefix = f.type === 'bugreport' ? 'bug' : 'suggestion';
  const key =
    f.status === 'resolved' && prefix === 'suggestion'
      ? 'suggestionImplemented'
      : prefix + f.status[0].toUpperCase() + f.status.slice(1);
  for (const id of new Set([f.userId, ...f.followers])) {
    try {
      const headline = ['accepted', 'investigating', 'found', 'resolved', 'rejected'].includes(f.status)
        ? await translateForUser(id, 'feedbackDm.' + key, { title: f.title })
        : f.title;
      const channel = await client.channels.fetch(f.channelId);
      if (!channel?.isThread()) return;
      await (
        await client.users.fetch(id)
      ).send(
        box(
          ['### ' + f.ref + ' · ' + f.status, headline, f.note, f.workaround, channel.url, f.trelloCardUrl]
            .filter(Boolean)
            .join('\n'),
          ...(f.status === 'resolved' ? [row(button('Still broken?', 'reopen:' + f.messageId))] : []),
        ),
      );
    } catch {
      /* DMs may be disabled. */
    }
  }
}
