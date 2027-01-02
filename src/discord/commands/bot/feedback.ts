import { SlashCommandBuilder } from 'discord.js';
import type { Command } from '#structures/types.ts';
import Feedback from '#models/Feedback.ts';
import { developer } from '#helpers/discord/feedback/service.ts';
import { run, health } from '#helpers/discord/feedback/worker.ts';
const builder = new SlashCommandBuilder().setName('feedback').setDescription('Feedback administration');
for (const name of ['status', 'sync', 'repair', 'stats', 'known-issues', 'migrate', 'search']) {
  builder.addSubcommand((s) => {
    s.setName(name).setDescription(name === 'migrate' ? 'Preview unlinked records' : 'Feedback · ' + name);
    if (name === 'search')
      s.addStringOption((o) =>
        o.setName('query').setDescription('Report ID or title').setRequired(true).setMaxLength(90),
      );
    return s;
  });
}
export default {
  data: builder,
  devOnly: true,
  nodefer: true,
  auth: false,
  async execute(i) {
    await i.deferReply({ flags: 64 });
    if (!developer(i.user.id)) {
      await i.editReply('Developers only');
      return;
    }
    const cmd = i.options.getSubcommand();
    if (['repair', 'sync', 'known-issues'].includes(cmd)) await run(i.client, true);
    const q = i.options.getString('query')?.toLowerCase();
    const all = await Feedback.find().select('ref title status channelId nextSync failure held');
    const lines = [
      'Trello · ' + health,
      'Records · ' +
        all.length +
        ' · awaiting sync ' +
        all.filter((f) => f.nextSync).length +
        ' · errors ' +
        all.filter((f) => f.failure).length +
        ' · review ' +
        all.filter((f) => f.held).length,
    ];
    if (q || cmd === 'migrate') {
      for (const f of all.filter((f) => (q ? (f.ref + ' ' + f.title).toLowerCase().includes(q) : !f.ref)))
        lines.push((f.ref || f.channelId) + ' · ' + f.status + ' · ' + f.title);
    } else
      for (const s of new Set(all.map((f) => f.status)))
        lines.push(s + ' · ' + all.filter((f) => f.status === s).length);
    await i.editReply({ content: lines.join('\n').slice(0, 1950), allowedMentions: { parse: [] } });
  },
} satisfies Command;
