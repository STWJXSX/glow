/**
 * Finds new slash commands for the Glow news.
 * Runs after every command registration, so commands published by glow-core are covered too.
 */

import type { ExtendedClient } from '#structures/types.ts';
import { isPremiumProductCommandName } from '#helpers/core/client/premium.ts';
import { GlowNewsSeen } from '#models/GlowNews.ts';
import type { CommandEntry } from './newsEmbeds.ts';
import { publishNews } from './publishNews.ts';

const SUBCOMMAND = 1;
const SUBCOMMAND_GROUP = 2;

interface CommandNode {
  name: string;
  type?: number;
  description?: string;
  description_localizations?: Record<string, string> | null;
  options?: CommandNode[];
}

export function listCommandEntries(commands: readonly object[]): CommandEntry[] {
  const entries: CommandEntry[] = [];
  const visit = (node: CommandNode, parent: string): void => {
    const path = parent ? `${parent} ${node.name}` : node.name;
    const children = (node.options ?? []).filter((o) => o.type === SUBCOMMAND || o.type === SUBCOMMAND_GROUP);
    entries.push({
      path,
      description: node.description ?? '',
      localizations: node.description_localizations,
      runnable: children.length === 0,
    });
    for (const child of children) visit(child, path);
  };
  for (const command of commands as CommandNode[]) visit(command, '');
  return entries;
}

/** Unseen entries; a new command is listed once, without repeating each of its subcommands. */
export function findNewEntries(entries: CommandEntry[], seen: readonly string[]): CommandEntry[] {
  const known = new Set(seen);
  const fresh = entries.filter((entry) => !known.has(entry.path));
  const freshPaths = new Set(fresh.map((entry) => entry.path));
  return fresh.filter((entry) => {
    const parent = entry.path.slice(0, Math.max(0, entry.path.lastIndexOf(' ')));
    return !freshPaths.has(parent);
  });
}

/**
 * @param complete whether every command loaded. The first run only records what exists, and an
 * incomplete list would make the missing commands look new later.
 */
export async function announceNewCommands(
  client: ExtendedClient,
  commands: readonly object[],
  complete: boolean,
): Promise<void> {
  // These come and go with the monetization switch.
  const entries = listCommandEntries(commands)
    .filter((entry) => !isPremiumProductCommandName(entry.path.split(' ')[0]));

  // Records and reads in one step, so overlapping reloads cannot post the same command twice.
  const previous = await GlowNewsSeen.findOneAndUpdate(
    { _id: 'commands' },
    { $addToSet: { paths: { $each: entries.map((entry) => entry.path) } } },
    { upsert: complete, returnDocument: 'before' },
  ).lean();
  if (!previous) return;

  const fresh = findNewEntries(entries, previous.paths ?? []);
  if (fresh.length === 0) return;

  await publishNews(client, `commands:${new Date().toISOString()}`, { type: 'commands', data: { entries: fresh } });
}
