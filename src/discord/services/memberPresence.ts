import { randomBytes } from 'node:crypto';
import type { ExtendedClient } from '../structures/types.ts';

const GUILD_ID = '810129117260283915';
const REQUEST_GUILD_MEMBERS = 8;
const CACHE_MS = 10_000;
const TIMEOUT_MS = 4000;

/** `status` is null when the user is not in the GLOW server: Discord does not say anything about them. */
export interface MemberPresence {
  status: 'online' | 'idle' | 'dnd' | 'offline' | null;
  /** Online only from the phone, which Discord draws with its own symbol. */
  mobile: boolean;
  username: string | null;
  avatar: string | null;
}

const recent = new Map<string, { at: number; value: Promise<MemberPresence> }>();

/**
 * Asks the gateway on demand. The bot does not keep presences in memory, and one request
 * per open launcher is far cheaper than caching those of the whole server.
 */
function request(client: ExtendedClient, discordId: string): Promise<MemberPresence> {
  const guild = client.guilds.cache.get(GUILD_ID);
  if (!client.isReady() || !guild) return Promise.reject(new Error('NOT_READY'));
  const nonce = randomBytes(16).toString('hex');
  return new Promise((resolve, reject) => {
    const finish = () => {
      clearTimeout(timer);
      client.ws.off('GUILD_MEMBERS_CHUNK' as any, onChunk);
    };
    const onChunk = (chunk: any) => {
      if (chunk?.nonce !== nonce) return;
      finish();
      const member = chunk.members?.find((entry: any) => entry.user?.id === discordId);
      const presence = chunk.presences?.find((entry: any) => entry.user?.id === discordId);
      const { desktop, web, mobile } = presence?.client_status ?? {};
      const status = ['online', 'idle', 'dnd'].includes(presence?.status) ? presence.status : 'offline';
      resolve({
        status: member ? status : null,
        mobile: status === 'online' && mobile === 'online' && !desktop && !web,
        username: member ? member.user.global_name || member.user.username : null,
        avatar: member?.user.avatar ?? null,
      });
    };
    const timer = setTimeout(() => { finish(); reject(new Error('TIMEOUT')); }, TIMEOUT_MS);
    client.ws.on('GUILD_MEMBERS_CHUNK' as any, onChunk);
    try {
      guild.shard.send({
        op: REQUEST_GUILD_MEMBERS,
        d: { guild_id: GUILD_ID, user_ids: [discordId], presences: true, nonce },
      });
    } catch (error) {
      finish();
      reject(error);
    }
  });
}

export function getMemberPresence(client: ExtendedClient, discordId: string): Promise<MemberPresence> {
  const now = Date.now();
  for (const [id, entry] of recent) if (now - entry.at >= CACHE_MS) recent.delete(id);
  const known = recent.get(discordId);
  if (known) return known.value;
  const value = request(client, discordId);
  recent.set(discordId, { at: now, value });
  value.catch(() => recent.delete(discordId));
  return value;
}
