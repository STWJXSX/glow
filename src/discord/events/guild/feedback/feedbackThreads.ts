import type { BotEvent } from '#structures/types.ts';
import { FEEDBACK_FORUM_ID } from '#helpers/discord/feedback/feedbackForum.ts';
import { ingest } from '#helpers/discord/feedback/service.ts';
import { run, warn } from '#helpers/discord/feedback/worker.ts';

export default {
  name: 'threadCreate',
  async execute(client, t) {
    if (t.parentId !== FEEDBACK_FORUM_ID || t.ownerId === client.user?.id) return;
    try {
      await ingest(t);
      void run(client);
    } catch (e) {
      warn(e);
    }
  },
} satisfies BotEvent<'threadCreate'>;
