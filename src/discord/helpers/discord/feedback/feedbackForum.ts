/**
 * FEEDBACK FORUM
 * Each bug report / suggestion becomes a forum post (with status tags) in
 * FEEDBACK_FORUM_ID, plus an optional Trello card.
 *
 * The post's starter message id equals the thread id, so Feedback.messageId
 * and Feedback.channelId both store the thread id.
 */

import { ChannelFlags, ChannelType, type ForumChannel, type GuildForumTagData } from 'discord.js';
import type { ExtendedClient } from '#structures/types.ts';
import type { FeedbackStatus, FeedbackType } from '#models/Feedback.ts';
import { log } from '#helpers/core/logger.ts';

export const FEEDBACK_FORUM_ID = process.env.FEEDBACK_FORUM_ID ?? '1552249984580198430';

const TAGS = {
  bugreport: { name: 'Bug', emoji: '🐛' },
  suggestion: { name: 'Suggestion', emoji: '💡' },
  pending: { name: 'Pending', emoji: '🕓' },
  accepted: { name: 'Accepted', emoji: '✅' },
  investigating: { name: 'Investigating', emoji: '🔍' },
  found: { name: 'Found', emoji: '🎯' },
  resolved: { name: 'Resolved', emoji: '🛠️' },
  implemented: { name: 'Implemented', emoji: '🚀' },
  rejected: { name: 'Rejected', emoji: '❌' },
  planned: { name: 'Planned', emoji: '📅' },
  progress: { name: 'In Progress', emoji: '🛠️' },
  testing: { name: 'Testing', emoji: '🧪' },
  release: { name: 'Pending Release', emoji: '📦' },
  duplicate: { name: 'Duplicate', emoji: '🔗' },
  guide: { name: 'Guide', emoji: '📌' },
} as const;

type TagKey = keyof typeof TAGS;

export async function getFeedbackForum(client: ExtendedClient): Promise<ForumChannel | null> {
  const ch = await client.channels.fetch(FEEDBACK_FORUM_ID).catch(() => null);
  if (!ch || ch.type !== ChannelType.GuildForum) {
    log.events.warn({ forumId: FEEDBACK_FORUM_ID }, '[FeedbackForum] Not found or not a forum');
    return null;
  }
  return ch as ForumChannel;
}

/** Creates any missing status/type tags and returns name → id. */
export async function ensureTags(forum: ForumChannel): Promise<Map<TagKey, string>> {
  const missing = (Object.keys(TAGS) as TagKey[]).filter(
    (k) => !forum.availableTags.some((t) => t.name === TAGS[k].name),
  );
  const moderated = (name: string, fallback = false) => {
    const key = Object.keys(TAGS).find((k) => TAGS[k as TagKey].name === name);
    return key ? !['bugreport', 'suggestion'].includes(key) : fallback;
  };
  if (missing.length || forum.availableTags.some((t) => t.moderated !== moderated(t.name, t.moderated))) {
    const existing: GuildForumTagData[] = forum.availableTags.map((t) => ({
      id: t.id,
      name: t.name,
      moderated: moderated(t.name, t.moderated),
      emoji: t.emoji,
    }));
    const added: GuildForumTagData[] = missing.map((k) => ({
      moderated: moderated(TAGS[k].name),
      name: TAGS[k].name,
      emoji: { id: null, name: TAGS[k].emoji },
    }));
    await forum
      .setAvailableTags([...existing, ...added].slice(0, 20))
      .catch((e) => log.events.warn({ error: e?.message }, '[FeedbackForum] Could not create tags'));
  }
  const map = new Map<TagKey, string>();
  for (const k of Object.keys(TAGS) as TagKey[]) {
    const tag = forum.availableTags.find((t) => t.name === TAGS[k].name);
    if (tag) map.set(k, tag.id);
  }
  return map;
}

export function tagIds(map: Map<TagKey, string>, type: FeedbackType, status: FeedbackStatus): string[] {
  // Suggestions are "Implemented" instead of "Resolved"
  const statusKey: TagKey = status === 'resolved' && type === 'suggestion' ? 'implemented' : status;
  return [map.get(type), map.get(statusKey)].filter((x): x is string => !!x);
}

const TUTORIAL_TITLE = '📌 How to send a suggestion or bug report';

const TUTORIAL_TEXT = [
  '# How to send a suggestion or bug report',
  'Create a post with **Bug** or **Suggestion**, a clear title and details. Text may appear on public Trello. Never share private data.',
  '',
  '## How to send one',
  '1. Use **`/suggestion`** for an idea or **`/report bugs`** for a bug. It works in any server or in DMs with the bot.',
  '2. Fill in the form: title, description and up to three screenshots. Any language is fine; it is translated to English automatically.',
  '3. The bot opens a post here with your text. You are added to it automatically.',
  '',
  '## Adding more info',
  'Only **you** (the author) and the team can write in your post. Reply there to add details, screenshots or updates.',
  '',
  '## What the tags mean',
  '🕓 **Pending**: waiting for review',
  '✅ **Accepted**: approved by the team',
  '🔍 **Investigating** (bugs): we are looking into it',
  '🎯 **Found** (bugs): we found the cause',
  '🛠️ **Resolved** (bugs): fixed',
  '🚀 **Implemented** (suggestions): now in the bot',
  '❌ **Rejected**: not going ahead (the post is closed)',
  '',
  'You will get a **DM** every time the status changes.',
].join('\n');

/**
 * Idempotent forum setup: permissions, tags and the pinned guide post.
 * Members can read and reply in threads and create posts.
 */
export async function ensureFeedbackForumSetup(client: ExtendedClient): Promise<void> {
  const forum = await getFeedbackForum(client);
  if (!forum) return;

  try {
    await forum.permissionOverwrites.edit(
      forum.guild.roles.everyone,
      { SendMessages: true, SendMessagesInThreads: true },
      { reason: 'Feedback forum: enable member posts' },
    );
    if (client.user) {
      await forum.permissionOverwrites.edit(client.user.id, {
        ViewChannel: true,
        CreatePublicThreads: true,
        SendMessages: true,
        SendMessagesInThreads: true,
        ManageThreads: true,
      });
    }
  } catch (err: any) {
    log.events.warn({ error: err?.message }, '[FeedbackForum] Could not set forum permissions');
  }

  try {
    const tags = await ensureTags(forum);
    const guideTag = tags.get('guide');

    const active = await forum.threads.fetchActive();
    const archived = await forum.threads.fetchArchived();
    let guide =
      active?.threads.find((t) => t.ownerId === client.user?.id && t.name === TUTORIAL_TITLE) ??
      archived?.threads.find((t) => t.ownerId === client.user?.id && t.name === TUTORIAL_TITLE) ??
      null;

    if (!guide) {
      guide = await forum.threads.create({
        name: TUTORIAL_TITLE,
        appliedTags: guideTag ? [guideTag] : [],
        message: { content: TUTORIAL_TEXT },
        reason: 'Feedback forum guide',
      });
      log.events.info({ threadId: guide.id }, '[FeedbackForum] Guide post created');
    }
    if (guide.archived) await guide.setArchived(false);
    const starter = await guide.fetchStarterMessage();
    if (starter && starter.content !== TUTORIAL_TEXT) await starter.edit(TUTORIAL_TEXT);
    if (!guide.flags.has(ChannelFlags.Pinned)) await guide.pin();
    if (!guide.locked) await guide.setLocked(true);
  } catch (err: any) {
    log.events.warn({ error: err?.message }, '[FeedbackForum] Guide post setup failed');
  }
}
