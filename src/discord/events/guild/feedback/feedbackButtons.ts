import { MessageFlags, ModalBuilder } from 'discord.js';
import type { BotEvent } from '#structures/types.ts';
import Feedback from '#models/Feedback.ts';
import { getFeedbackForum } from '#helpers/discord/feedback/feedbackForum.ts';
import { change, developer, images, post, ingest, closed } from '#helpers/discord/feedback/service.ts';
import { run, warn } from '#helpers/discord/feedback/worker.ts';
import { allowed, priorities } from '#helpers/discord/feedback/trello.ts';
import { field, manage, showForm, notifications, row, button } from '#helpers/discord/feedback/ui.ts';

const event: BotEvent<'interactionCreate'> = {
  name: 'interactionCreate',
  async execute(client, i) {
    if (!i.isButton() && !i.isStringSelectMenu() && !i.isModalSubmit()) return;
    if (!i.customId.startsWith('fb:')) {
      if (['feedback_accept', 'feedback_reject', 'feedback_status'].includes(i.customId))
        await i.reply({ content: 'Use the new Manage panel below.', flags: 64 });
      return;
    }
    const [, action, id] = i.customId.split(':');
    const ephemeral = { flags: MessageFlags.Ephemeral as const };
    try {
      if (action === 'new' && i.isButton() && (id === 'bugreport' || id === 'suggestion'))
        return await showForm(i, id);
      if (action === 'submit' && i.isModalSubmit() && (id === 'bugreport' || id === 'suggestion')) {
        await i.deferReply(ephemeral);
        const read = (key: string) => i.fields.getTextInputValue(key).trim();
        const title = read('title').replace(/[\r\n]+/g, ' ');
        const desc = [read('feature'), read('description'), read('details')].filter(Boolean).join('\n\n');
        if (!title || !read('description')) {
          await i.editReply('Title and description required.');
          return;
        }
        const files = await images([...(i.fields.getUploadedFiles('images', false)?.values() ?? [])]).catch(
          () => null,
        );
        if (!files) {
          await i.editReply('Use up to 3 valid PNG, JPEG or WebP images, each under 8 MB and 24 MP.');
          return;
        }
        const forum = await getFeedbackForum(client);
        if (!forum) throw Error('Missing forum');
        const f = await post(forum, id, title, desc, i.user.id, i.guildId ?? 'dm', files);
        void run(client);
        await i.editReply(
          '✅ ' +
            f.ref +
            ' · ' +
            (f.held ? 'Pending public review' : 'Trello sync pending') +
            '\nhttps://discord.com/channels/' +
            forum.guildId +
            '/' +
            f.channelId,
        );
        return;
      }
      if (action.startsWith('choose') && i.channel?.isThread() && i.channel.id === id) {
        if (i.channel.ownerId !== i.user.id && !developer(i.user.id)) {
          await i.reply({ ...ephemeral, content: 'Only the author can choose.' });
          return;
        }
        await i.deferReply(ephemeral);
        const f = await ingest(i.channel, action === 'chooseBug' ? 'bugreport' : 'suggestion');
        if (f) {
          void run(client);
          await i.message?.delete().catch(() => {});
        }
        await i.editReply(f ? f.ref : 'Edit your first message to include a description.');
        return;
      }
      const verb = i.isStringSelectMenu() ? i.values[0] : action;
      const admin = developer(i.user.id);
      if (!admin && !['vote', 'follow', 'subscribe', 'mute', 'options', 'reopen'].includes(verb)) {
        await i.reply({ ...ephemeral, content: 'Developers only.' });
        return;
      }
      const f = await Feedback.findOne({ messageId: id, ref: { $exists: true } });
      if (!f) throw Error('Report unavailable');
      const es = i.locale.startsWith('es');
      if (['follow', 'subscribe', 'mute'].includes(verb) && i.isButton()) {
        if (verb === 'follow') {
          await i.reply({ ...ephemeral, ...notifications(f, i.user.id, es) });
        } else {
          if (f.userId !== i.user.id) {
            const op = verb === 'subscribe' ? '$addToSet' : '$pull';
            const updated = await Feedback.findByIdAndUpdate(
              f._id,
              { [op]: { followers: i.user.id } },
              { new: true },
            );
            if (!updated) throw Error('Report unavailable');
            await i.update(notifications(updated, i.user.id, es));
          } else await i.update(notifications(f, i.user.id, es));
        }
        return;
      }
      if (verb === 'manage' || verb === 'options') {
        const controls = admin ? [manage(f)] : [];
        if (admin && f.status === 'pending')
          controls.unshift(
            row(
              button(f.held ? 'Accept & publish' : 'Accept', 'accepted:' + id, 3),
              button('Reject', 'rejected:' + id, 4),
            ),
          );
        await i.reply({
          ...ephemeral,
          content:
            '**' +
            f.ref +
            '** · ' +
            f.priority +
            ' priority\n' +
            (f.type === 'bugreport' ? 'Use “Me too” if this also affects you.' : 'Upvote to support this idea.') +
            ' Click again to remove your vote.',
          components: controls,
        });
        return;
      }
      const labels: Record<string, string> = {
        rejected: 'Reason for rejection',
        duplicate: 'Original report ID',
        info: 'Question for the author',
        resolved: 'Release version or resolution',
        edit: 'Edit summary',
        reopen: 'What is still broken?',
      };
      if (labels[verb] && !i.isModalSubmit()) {
        const fields =
          verb === 'edit'
            ? [
                field('title', 'Public title', 100, true, f.titleEn || f.title),
                field('description', 'Public summary', 2500, true, f.descriptionEn || f.description),
                field('workaround', 'Workaround', 300, false, f.workaround),
              ]
            : [field('note', labels[verb], 400, verb !== 'resolved')];
        await i.showModal(
          new ModalBuilder()
            .setTitle(labels[verb])
            .setCustomId('fb:' + verb + ':' + id)
            .addLabelComponents(...fields),
        );
        return;
      }
      await i.deferReply(ephemeral);
      let patch: Record<string, unknown> = {};

      if (verb === 'vote') {
        const key = 'votes';
        const remove = f[key].includes(i.user.id);
        const op = remove ? '$pull' : '$addToSet';
        await Feedback.updateOne(
          { _id: f._id },
          {
            [op]: { [key]: i.user.id },
            $inc: { revision: 1 },
            $set: { nextSync: new Date() },
          },
        );

        await i.editReply(
          remove
            ? es
              ? 'Has retirado tu voto.'
              : 'Vote removed.'
            : es
              ? 'Voto registrado. Pulsa de nuevo para retirarlo.'
              : 'Vote recorded. Click again to undo.',
        );
        return;
      }
      const note = i.isModalSubmit() && verb !== 'edit' ? i.fields.getTextInputValue('note').trim() : '';
      if (verb === 'reopen') {
        const channel = await client.channels.fetch(f.channelId);
        if (
          !channel?.isThread() ||
          !closed(f.status) ||
          (!f.followers.includes(i.user.id) && i.user.id !== f.userId)
        )
          throw Error('Invalid request');
        for (const dev of (process.env.DEVELOPER_IDS ?? '').split(',').filter(Boolean))
          await client.users
            .send(dev.trim(), {
              content: 'Reopen requested · ' + f.ref + '\n' + note + '\n' + channel.url,
              allowedMentions: { parse: [] },
            })
            .catch(() => {});
        await i.editReply('Reopening requested.');
        return;
      }
      if (!admin) throw Error('Forbidden');
      if (verb === 'edit' && i.isModalSubmit()) {
        patch = {
          titleEn: i.fields.getTextInputValue('title').trim(),
          descriptionEn: i.fields.getTextInputValue('description').trim(),
          workaround: i.fields.getTextInputValue('workaround').trim(),
        };
      } else if (verb === 'info') patch = { note, infoRequested: true };
      else if (verb === 'publish' || verb === 'images')
        patch = { held: false, ...(verb === 'images' ? { shareImages: true, imagesDone: false } : {}) };
      else if (verb === 'show' || verb === 'hide') patch = { visible: verb === 'show' };
      else if (priorities.includes(verb)) patch = { priority: verb };
      else if (allowed(f).includes(verb)) {
        if (verb === 'duplicate' && !(await Feedback.exists({ ref: note.toUpperCase(), _id: { $ne: f._id } }))) {
          await i.editReply('Enter another existing report ID.');
          return;
        }
        patch = { status: verb, note, ...(verb === 'accepted' ? { held: false } : {}) };
      } else throw Error('Unknown action');
      await change(client, f, patch, !!patch.status || verb === 'info');
      void run(client);
      await i.editReply('Saved');
    } catch (e) {
      warn(e);
      const content = 'Could not confirm the change. Check the post before retrying.';
      if (i.deferred || i.replied) await i.editReply(content).catch(() => {});
      else await i.reply({ ...ephemeral, content }).catch(() => {});
    }
  },
};
export default event;
