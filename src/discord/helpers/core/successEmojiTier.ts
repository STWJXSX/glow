/**
 * Tier-aware success & loading emojis: premium users see the gold GIFs, everyone else the green ones.
 *
 * Commands keep using `getEmoji(client, 'success')` / `getEmoji(client, 'loading')`; this module
 * rewrites those generic emojis synchronously right before the payload leaves the bot using the
 * in-memory premium ID Set, so every reply (embeds, content, Components V2) follows the rule
 * without touching each command or hitting MongoDB.
 */

import {
  CommandInteraction,
  MessageComponentInteraction,
  ModalSubmitInteraction,
  type Client,
} from 'discord.js';
import {
  hasLoadingEmoji,
  hasSuccessEmoji,
  swapLoadingEmoji,
  swapSuccessEmoji,
} from './emojis.ts';
import { isPremiumEmbedUser } from './embedHelper.ts';
import { log } from './logger.ts';

type Json = unknown;

function toPlain(value: Json): Json {
  if (value && typeof value === 'object' && typeof (value as { toJSON?: unknown }).toJSON === 'function') {
    return (value as { toJSON: () => Json }).toJSON();
  }
  return value;
}

function swapTierEmojis(text: string, premium: boolean, client?: Client | null): string {
  return swapLoadingEmoji(swapSuccessEmoji(text, premium, client), premium, client);
}

function hasTierEmoji(text: string): boolean {
  return hasSuccessEmoji(text) || hasLoadingEmoji(text);
}

function deepSwap(value: Json, premium: boolean, client?: Client | null): Json {
  if (typeof value === 'string') return swapTierEmojis(value, premium, client);
  if (Array.isArray(value)) return value.map((v) => deepSwap(toPlain(v), premium, client));
  if (value && typeof value === 'object') {
    const out: Record<string, Json> = {};
    for (const [k, v] of Object.entries(value)) out[k] = deepSwap(toPlain(v), premium, client);
    return out;
  }
  return value;
}

function containsTierEmoji(value: Json): boolean {
  try {
    return hasTierEmoji(JSON.stringify(value, (_k, v) => toPlain(v)));
  } catch {
    return false;
  }
}

/** Rewrites generic success/loading emojis inside a reply payload (string or options object) for `userId`. */
export function applySuccessTier<T>(payload: T, userId: string | null | undefined, client?: Client | null): T {
  if (payload == null) return payload;
  if (typeof payload === 'string') {
    if (!hasTierEmoji(payload)) return payload;
    return swapTierEmojis(payload, isPremiumEmbedUser(userId), client) as T;
  }
  if (typeof payload !== 'object') return payload;

  const p = payload as Record<string, Json>;
  const keys = ['content', 'embeds', 'components'].filter((k) => p[k] != null && containsTierEmoji(p[k]));
  if (keys.length === 0) return payload;

  const premium = isPremiumEmbedUser(userId);
  const next: Record<string, Json> = { ...p };
  for (const k of keys) next[k] = deepSwap(k === 'content' ? p[k] : toPlain(p[k]), premium, client);
  return next as T;
}

let installed = false;

/** Patches interaction reply methods once at startup. */
export function installSuccessEmojiTier(): void {
  if (installed) return;
  installed = true;

  const methods = ['reply', 'editReply', 'followUp', 'update'] as const;
  const protos = [CommandInteraction.prototype, MessageComponentInteraction.prototype, ModalSubmitInteraction.prototype];

  for (const proto of protos) {
    for (const method of methods) {
      const original = (proto as unknown as Record<string, unknown>)[method];
      if (typeof original !== 'function') continue;
      (proto as unknown as Record<string, unknown>)[method] = function patched(this: CommandInteraction, ...args: unknown[]) {
        // editReply / followUp may take (options) or (messageId, options) shapes; payload is the last arg.
        const idx = args.length - 1;
        if (idx >= 0) {
          try {
            args[idx] = applySuccessTier(args[idx], this.user?.id, this.client);
          } catch (err) {
            log.commands.warn({ err, method }, '[successEmojiTier] swap failed, sending original');
          }
        }
        return (original as (...a: unknown[]) => unknown).apply(this, args);
      };
    }
  }
}
