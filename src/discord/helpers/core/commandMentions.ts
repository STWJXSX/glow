import { ApplicationCommandOptionType, type Client, type Guild } from 'discord.js';

interface RegisteredCommandEntry {
  id: string;
  /** Valid subcommand paths relative to the command (e.g. `"redeem"`, `"whitelist add"`). */
  subcommands: Set<string>;
}

const COMMAND_BACKTICK_RE = /`\/([a-z][a-z0-9_-]*(?:\s+[a-z][a-z0-9_-]*){0,2})`/gi;

function collectSubcommands(options: readonly any[] | undefined): Set<string> {
  const subs = new Set<string>();
  if (!options?.length) return subs;

  for (const opt of options) {
    if (opt.type === ApplicationCommandOptionType.Subcommand) {
      subs.add(String(opt.name).toLowerCase());
    } else if (opt.type === ApplicationCommandOptionType.SubcommandGroup && Array.isArray(opt.options)) {
      const groupName = String(opt.name).toLowerCase();
      for (const sub of opt.options) {
        if (sub.type === ApplicationCommandOptionType.Subcommand) {
          subs.add(`${groupName} ${String(sub.name).toLowerCase()}`);
        }
      }
    }
  }

  return subs;
}

function buildCommandTree(
  client: Client | null | undefined,
  guild?: Guild | null,
): Map<string, RegisteredCommandEntry> {
  const tree = new Map<string, RegisteredCommandEntry>();

  client?.application?.commands.cache.forEach((cmd) => {
    tree.set(cmd.name.toLowerCase(), {
      id: cmd.id,
      subcommands: collectSubcommands(cmd.options),
    });
  });

  guild?.commands.cache.forEach((cmd) => {
    const key = cmd.name.toLowerCase();
    if (!tree.has(key)) {
      tree.set(key, {
        id: cmd.id,
        subcommands: collectSubcommands(cmd.options),
      });
    }
  });

  return tree;
}

/**
 * Format a slash command (or subcommand) as a Discord clickable mention `</name:id>`.
 * Falls back to `` `/name` `` if the command isn't found in cache.
 */
export function formatCommandMention(
  client: Client | null | undefined,
  commandPath: string,
  guild?: Guild | null,
): string {
  const clean = commandPath.replace(/^\/+/, '').trim();
  const parts = clean.split(/\s+/);
  const rootName = parts[0]?.toLowerCase();
  if (!rootName) return `\`/${clean}\``;

  const entry = buildCommandTree(client, guild).get(rootName);
  if (!entry) return `\`/${clean}\``;

  if (parts.length > 1) {
    const subPath = parts.slice(1).join(' ').toLowerCase();
    if (!entry.subcommands.has(subPath)) {
      return `\`/${clean}\``;
    }
    return `</${rootName} ${subPath}:${entry.id}>`;
  }

  return `</${rootName}:${entry.id}>`;
}

/**
 * Replaces backticked slash command references (e.g. `` `/dupe` ``, `` `/login` ``,
 * `` `/premium redeem` ``) with clickable Discord mentions (`</dupe:id>`) when the
 * command exists in the bot's registered command cache.
 */
export function linkifyCommandMentions(
  text: string,
  client: Client | null | undefined,
  guild?: Guild | null,
): string {
  if (!text || !client || !text.includes('`/')) return text;

  const tree = buildCommandTree(client, guild);
  if (tree.size === 0) return text;

  return text.replace(COMMAND_BACKTICK_RE, (fullMatch, rawPath: string) => {
    const parts = rawPath.trim().split(/\s+/);
    const rootName = parts[0]?.toLowerCase();
    if (!rootName) return fullMatch;

    const entry = tree.get(rootName);
    if (!entry) return fullMatch;

    if (parts.length === 1) {
      return `</${rootName}:${entry.id}>`;
    }

    const subPath = parts.slice(1).join(' ').toLowerCase();
    if (entry.subcommands.has(subPath)) {
      return `</${rootName} ${subPath}:${entry.id}>`;
    }

    return fullMatch;
  });
}
