import { ChannelType, type Client, type ThreadChannel } from 'discord.js';
import Feedback, { type IFeedback } from '#models/Feedback.ts';
import { log } from '#helpers/core/logger.ts';
import { FEEDBACK_FORUM_ID, tagIds, ensureTags } from './feedbackForum.ts';
import { change, closed, images, ingest, translateRecord } from './service.ts';
import { setup, incoming, lookup, known, syncCard, priorities, upload, type Snapshot } from './trello.ts';
import { getEmojiByShortName, waitForFixedEmojiSync } from '#helpers/core/emojiService.ts';
import { panel, issuePages } from './ui.ts';

const issues = process.env.FEEDBACK_KNOWN_ISSUES_ID ?? '1584883339612131368';
export async function scan(client: Client) {
  const forum = await client.channels.fetch(FEEDBACK_FORUM_ID);
  if (forum?.type !== ChannelType.GuildForum) throw Error('Missing forum');
  const threads = [...(await forum.threads.fetchActive()).threads.values()];
  let before: Date | undefined;
  do {
    const page = await forum.threads.fetchArchived({ limit: 100, before });
    threads.push(...page.threads.values());
    before = page.hasMore ? (page.threads.last()?.archivedAt ?? undefined) : undefined;
  } while (before);
  const tracked = await Feedback.distinct('channelId', { ref: { $exists: true } });

  for (const t of threads) if (!tracked.includes(t.id)) await ingest(t).catch(warn);
}
export function warn(error: unknown) {
  log.events.warn(
    { error: error instanceof Error ? error.message.slice(0, 160) : 'unknown' },
    '[Feedback] Sync failed',
  );
}
async function knownIssues(client: Client, data?: Snapshot) {
  const channel = await client.channels.fetch(issues);
  if (channel?.type !== ChannelType.GuildText) throw Error('Missing Known Issues');
  const existing = (await channel.messages.fetch({ limit: 100 }))
    .filter((m) => m.author.id === client.user?.id && JSON.stringify(m.components).includes('fb:new:bugreport'))
    .reverse();
  const all = await Feedback.find({ ref: { $exists: true }, type: 'bugreport', held: { $ne: true } });
  const active = all
    .filter(known)
    .sort(
      (a, b) => priorities.indexOf(b.priority) - priorities.indexOf(a.priority) || b.votes.length - a.votes.length,
    );
  const recent = all
    .filter((f) => f.status === 'resolved' && f.closedAt?.getTime() > Date.now() - 604800000)
    .slice(0, 5);
  const old = [...existing.values()];
  if (!client.user) return;
  const avatar = client.user.displayAvatarURL({ size: 128 });
  for (const payload of issuePages(active, recent, channel.guildId, avatar, data?.shortUrl)) {
    const msg = old.shift();
    if (!msg) await channel.send(payload);
    else {
      const values = (v: unknown) =>
        JSON.stringify(v, (_key, val) =>
          val && typeof val === 'object' && !Array.isArray(val)
            ? Object.fromEntries(
                ['type', 'content', 'label', 'url', 'custom_id', 'components', 'accessory', 'style', 'media']
                  .filter((key) => val[key] != null)
                  .map((key) => [key, val[key]]),
              )
            : val,
        );
      if (values(msg.components) !== values(payload.components)) await msg.edit(payload);
    }
  }
  for (const msg of old) await msg.delete();
}
async function updatePanel(t: ThreadChannel, f: IFeedback) {
  if (t.parent?.type !== ChannelType.GuildForum) throw Error('Missing parent');
  const tags = tagIds(await ensureTags(t.parent), f.type, f.status);
  const matches = await Feedback.find({
    type: f.type,
    ref: { $exists: true },
    _id: { $ne: f._id },
    status: { $nin: ['resolved', 'rejected', 'duplicate'] },
  })
    .select('ref title')
    .sort({ createdAt: -1 })
    .limit(150);
  const words = new Set(
    f.title
      .toLowerCase()
      .split(/\W+/)
      .filter((w) => w.length > 3),
  );
  const similar = matches
    .filter(
      (m) =>
        m.title === f.title ||
        new Set(
          m.title
            .toLowerCase()
            .split(/\W+/)
            .filter((w) => words.has(w)),
        ).size >= 2,
    )
    .slice(0, 3)
    .map((m) => m.ref);
  const client = t.client;
  const appOwner = client.application.owner ?? (await client.application.fetch()).owner;
  const ownerId = appOwner && ('ownerId' in appOwner ? appOwner.ownerId : appOwner.id);
  if (!ownerId) throw Error('Missing application owner');
  const [authorName, ownerName] = await Promise.all(
    [f.userId, ownerId].map(async (id) => {
      const user = await client.users.fetch(id).catch(() => null);
      return user?.displayName || (id === ownerId ? 'Bot owner' : 'Post author');
    }),
  );
  await waitForFixedEmojiSync();
  const payload = panel(f, similar, {
    authorName,
    ownerName,
    ownerId,
    avatar: t.client.user.displayAvatarURL({ size: 128 }),
    author: getEmojiByShortName('glow_author'),
    owner: getEmojiByShortName('glow_owner'),
  });
  let control = f.controlId
    ? await t.messages.fetch(f.controlId).catch((e) => {
        if (e.code !== 10008) throw e;
        return null;
      })
    : null;
  if (!control) {
    const messages = await t.messages.fetch({ limit: 50 });
    control =
      messages.find(
        (m) => m.author.id === t.client.user.id && JSON.stringify(m.components).includes('fb:vote:' + t.id),
      ) ?? null;
  }
  const archived = t.archived;
  if (archived) await t.edit({ archived: false, locked: false });
  if (t.locked) await t.setLocked(false);
  if (tags.join() !== t.appliedTags.join()) await t.setAppliedTags(tags);
  if (control) await control.edit(payload);
  else control = await t.send(payload);
  await Feedback.updateOne({ _id: f._id }, { controlId: control.id });
  if (closed(f.status)) await t.edit({ locked: true, archived: true });
  else if (archived && f.origin === 'legacy' && !f.revision) await t.setArchived(true);
}
async function sync(client: Client, f: IFeedback, data?: Snapshot) {
  const t = await client.channels.fetch(f.channelId);
  if (!t?.isThread() || t.parentId !== FEEDBACK_FORUM_ID) throw Error('Missing thread');
  if (!f.titleEn && !f.held) {
    const fields = await translateRecord(f);
    await Feedback.updateOne({ _id: f._id, revision: f.revision }, fields);
    Object.assign(f, fields);
  }
  let failed: unknown;
  if (!f.held) {
    try {
      if (!data) throw Error('Board unavailable');
      const card = await syncCard(data, f, t.url);
      const changed = card.id !== f.trelloCardId;
      f.trelloCardId = card.id;
      f.trelloCardUrl = card.shortUrl;
      await Feedback.updateOne(
        { _id: f._id },
        { trelloCardId: card.id, trelloCardUrl: card.shortUrl, ...(changed ? { imagesDone: false } : {}) },
      );
      if (f.shareImages && (!f.imagesDone || changed)) {
        const start = await t.fetchStarterMessage({ force: true });
        if (!start) throw Error('Missing attachments');
        const files = [...start.attachments.values()].filter(
          (a) => f.origin !== 'forum' || f.attachmentIds.includes(a.id),
        );
        await upload(card.id, await images(files));
        await Feedback.updateOne({ _id: f._id }, { imagesDone: true });
      }
    } catch (e) {
      failed = e;
    }
  }
  await updatePanel(t, f);
  if (failed) throw failed;
}
let running = false,
  again = false,
  pendingRepair = false,
  lastReview = 0,
  lastScan = 0;
export let health = 'Starting';
export async function run(client: Client, repair = false) {
  if (running) {
    again = true;
    pendingRepair ||= repair;
    return;
  }
  repair ||= pendingRepair;
  pendingRepair = false;
  running = true;
  try {
    const review = repair || Date.now() - lastReview > 300000;
    if (repair || Date.now() - lastScan > 3600000) {
      await scan(client)
        .then(() => {
          lastScan = Date.now();
        })
        .catch(warn);
    }
    const due = { nextSync: { $lte: new Date() } };
    if (!review && !(await Feedback.exists(due))) return;
    const data = await setup().catch(async (e) => {
      // A busy startup may exhaust the first request's timeout. Refresh the
      // board snapshot before trying any writes again.
      if (e instanceof Error && e.name === 'TimeoutError')
        return setup().catch((error) => {
          warn(error);
          return undefined;
        });
      warn(e);
      return undefined;
    });
    health = data ? 'Connected' : 'Unavailable';
    if (review) {
      lastReview = Date.now();
      for (const f of await Feedback.find({ ref: { $exists: true }, nextSync: null })) {
        const card = data && lookup(data, f);
        const patch = data && card && !f.held ? incoming(data, card, f) : {};
        if (Object.keys(patch).length || repair || (!f.held && data && !card))
          await change(client, f, patch, !!patch.status).catch(warn);
      }
    }
    for (const f of await Feedback.find(due).sort({ nextSync: 1 }).limit(25)) {
      const filter = { _id: f._id, revision: f.revision };
      try {
        await sync(client, f, data);
        await Feedback.updateOne(filter, { $unset: { nextSync: 1, failure: 1 }, attempts: 0 });
      } catch (e) {
        warn(e);
        await Feedback.updateOne(filter, {
          $inc: { attempts: 1 },
          failure: e instanceof Error ? e.message.slice(0, 120) : 'error',
          nextSync: new Date(Date.now() + Math.min(3600000, 30000 * 2 ** f.attempts)),
        });
      }
    }
    await knownIssues(client, data);
  } catch (e) {
    warn(e);
  } finally {
    running = false;
    if (again) {
      again = false;
      void run(client);
    }
  }
}
