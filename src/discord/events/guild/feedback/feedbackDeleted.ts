import type { BotEvent } from '#structures/types.ts';
import Feedback from '#models/Feedback.ts';
import { FEEDBACK_FORUM_ID } from '#helpers/discord/feedback/feedbackForum.ts';
import { run } from '#helpers/discord/feedback/worker.ts';
export default {
  name: 'messageDelete',
  async execute(client, m) {
    if (m.channel.isThread() && m.channel.parentId === FEEDBACK_FORUM_ID) {
      const updated = await Feedback.updateOne(
        { channelId: m.channelId, controlId: m.id },
        { nextSync: new Date() },
      );
      if (updated.modifiedCount) void run(client);
    }
  },
} satisfies BotEvent<'messageDelete'>;
