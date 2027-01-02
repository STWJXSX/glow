/**
 * AVATAR HANDLER
 * Obtiene el avatar y nombre de la cuenta principal de un usuario
 */

import axios from 'axios';
import UsuarioInfo from '#models/UsuarioInfo.ts';
import UserPrivacy from '#models/UserPrivacy.ts';
import { log } from '#helpers/core/logger.ts';
import { Endpoints } from '#helpers/core/endpoints.ts';
import { ensureSlurpCatalog, getSlurpCatalogCached, getSlurpCosmeticIconUrlSync, getSlurpDefaultAvatarUrl } from '#helpers/core/slurpdbApi.ts';

export interface AuthorData {
  name: string;
  iconURL: string;
}

export interface AccountData {
  accountId: string;
  accessToken?: string;
  displayName: string;
}

export const DEFAULT_FORTNITE_AVATAR_URL = getSlurpDefaultAvatarUrl();

/** Fallback thumbnail when the account has no Fortnite outfit avatar (same as /lookup). */
export const EPIC_GAMES_LOGO_URL =
  'https://media.discordapp.net/attachments/1081977536684236880/1124346271742824599/Epic_Games_logo.png?width=412&height=478&ex=68332990&is=6831d810&hm=f6e0be48989f5fbddd8acc2ba851c15ae6277a8a7d23b42275177dca8db26004&';

const PRIVACY_CACHE_TTL_MS = 5 * 60 * 1000;
const privacyCache = new Map<string, { maskName: boolean; expiresAt: number }>();

/** Clear cached privacy for a user (call after privacy toggle). */
export function invalidatePrivacyCache(discordUserId: string): void {
  privacyCache.delete(discordUserId);
}

async function shouldMaskDisplayName(discordUserId: string): Promise<boolean> {
  const now = Date.now();
  const cached = privacyCache.get(discordUserId);
  if (cached && cached.expiresAt > now) return cached.maskName;

  try {
    const privacy = await UserPrivacy.findOne({ discordId: discordUserId });
    const maskName = privacy?.maskName ?? false;
    privacyCache.set(discordUserId, { maskName, expiresAt: now + PRIVACY_CACHE_TTL_MS });
    return maskName;
  } catch {
    return false;
  }
}

/**
 * Masks a display name: first + last char visible, rest replaced with *.
 * "stwjxsx" → "s*****x"   "AB" → "A*"   "A" → "*"
 */
export function maskDisplayName(name: string): string {
  if (name.length <= 1) return '*'.repeat(name.length);
  if (name.length === 2) return name[0] + '*';
  return name[0] + '*'.repeat(name.length - 2) + name[name.length - 1];
}

/** Nobody waits longer than this for a picture: then the last known one, or the default. */
const AVATAR_DEADLINE_MS = 3000;
const AVATAR_ATTEMPT_MS = 1500;
const AVATAR_ATTEMPTS = 2;
const AVATAR_RETRY_DELAY_MS = 200;
const AVATAR_FRESH_TTL_MS = 30 * 60 * 1000;

const avatarIdCache = new Map<string, { avatarId: string; fetchedAt: number }>();
const avatarLookups = new Map<string, Promise<string | null>>();

/** Null when Epic does not tell: no outfit yet, or it is hidden from the account that asks. */
async function requestAvatarId(accountId: string, accessToken: string): Promise<string | null> {
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await axios.get(
        `${Endpoints.ACCOUNT_AVATAR}/fortnite/ids?accountIds=${accountId}`,
        { headers: { Authorization: `bearer ${accessToken}` }, timeout: AVATAR_ATTEMPT_MS },
      );
      const avatarId = Array.isArray(response.data) ? response.data[0]?.avatarId : null;
      return avatarId ? String(avatarId) : null;
    } catch (err: any) {
      const status = err.response?.status;
      if (attempt >= AVATAR_ATTEMPTS || (status >= 400 && status < 500 && status !== 429)) throw err;
      await new Promise((resolve) => setTimeout(resolve, AVATAR_RETRY_DELAY_MS));
    }
  }
}

/** Working token of an account linked by the user, renewed when the stored one expired. */
async function renewedToken(discordUserId: string, accountId: string, rejected?: string): Promise<string | null> {
  const user = await UsuarioInfo.findOne({ id: discordUserId });
  if (!user?.deviceAuths?.some((auth) => auth.accountId === accountId)) return null;
  // Loaded here: the token code ends up importing the embeds, which import this file.
  const { refreshAccountToken } = await import('#helpers/epic/auth/tokenRefresh.ts');
  const { account } = await refreshAccountToken(user, accountId);
  if (account && account.accessToken === rejected) {
    return (await refreshAccountToken(user, accountId, true)).account?.accessToken ?? null;
  }
  return account?.accessToken ?? null;
}

async function lookupAvatarId(accountId: string, accessToken?: string, ownerId?: string): Promise<string | null> {
  let avatarId: string | null = null;
  try {
    if (!accessToken) throw Object.assign(new Error('No token'), { response: { status: 401 } });
    avatarId = await requestAvatarId(accountId, accessToken);
  } catch (err: any) {
    if (err.response?.status !== 401 || !ownerId) throw err;
    // Stored tokens last a few hours: most users who come back have an expired one.
    const token = await renewedToken(ownerId, accountId, accessToken);
    if (token) avatarId = await requestAvatarId(accountId, token);
  }
  if (avatarId) avatarIdCache.set(accountId, { avatarId, fetchedAt: Date.now() });
  return avatarId;
}

/**
 * Icon of the outfit an account has as avatar, or null when it cannot be known in time.
 * A late answer is still kept for the next time.
 * `ownerId`: Discord user who linked the account, to renew its session when needed.
 */
export async function getAccountAvatarIcon(
  accountId: string,
  accessToken?: string,
  ownerId?: string,
  deadlineMs = AVATAR_DEADLINE_MS,
): Promise<string | null> {
  const cached = avatarIdCache.get(accountId);
  const fresh = cached && Date.now() - cached.fetchedAt < AVATAR_FRESH_TTL_MS;

  let lookup: Promise<unknown> = Promise.resolve();
  if (!fresh && accountId) {
    // The result depends on who asks, so only identical questions are shared.
    const key = `${accountId}:${ownerId ?? ''}:${accessToken ?? ''}`;
    let pending = avatarLookups.get(key);
    if (!pending) {
      pending = lookupAvatarId(accountId, accessToken, ownerId)
        .catch((err: any) => {
          log.epic.debug({ accountId, error: err?.message }, 'Error obteniendo avatar de Epic');
          return null;
        })
        .finally(() => avatarLookups.delete(key));
      avatarLookups.set(key, pending);
    }
    lookup = pending;
  }
  // Without the catalog there is no picture for any id.
  const catalog = getSlurpCatalogCached() ? null : ensureSlurpCatalog().catch(() => null);

  let timer: NodeJS.Timeout | undefined;
  await Promise.race([
    Promise.all([lookup, catalog]),
    new Promise((resolve) => { timer = setTimeout(resolve, deadlineMs); }),
  ]);
  clearTimeout(timer);
  return getSlurpCosmeticIconUrlSync(avatarIdCache.get(accountId)?.avatarId, 'AthenaCharacter');
}

/** Fortnite outfit icon, or Epic Games logo when none is set (lookup-style). */
export async function getAccountThumbnailUrl(accountId: string, accessToken: string): Promise<string> {
  return await getAccountAvatarIcon(accountId, accessToken) ?? EPIC_GAMES_LOGO_URL;
}

/** Fortnite outfit icon for any Epic account (works for friends and non-friends). */
export async function getFortniteAccountAvatarUrl(accountId: string, accessToken: string): Promise<string> {
  return await getAccountAvatarIcon(accountId, accessToken) ?? getSlurpDefaultAvatarUrl();
}

/**
 * Obtiene la información del autor (nombre y avatar) de la cuenta principal
 * @param discordUserId ID del usuario de Discord
 * @param accountData Datos de la cuenta (opcional, si ya se tienen)
 * @returns Datos del autor o null si no tiene cuenta
 */
export async function getMainAccountAuthor(
  discordUserId: string,
  accountData?: AccountData
): Promise<AuthorData | null> {
  try {
    let accountId: string;
    let accessToken: string | undefined;
    let displayName: string;
    
    // Si se proporcionan los datos de la cuenta, usarlos directamente
    if (accountData) {
      accountId = accountData.accountId;
      accessToken = accountData.accessToken;
      displayName = accountData.displayName;
    } else {
      // Si no, buscar en la base de datos
      const user = await UsuarioInfo.findOne({ id: discordUserId });
      
      if (!user || !user.deviceAuths || user.deviceAuths.length === 0) {
        return null;
      }
      
      const mainAccount = user.deviceAuths.find((d: any) => d.cuentaMain);
      
      if (!mainAccount) {
        return null;
      }
      
      accountId = mainAccount.accountId;
      accessToken = mainAccount.accessToken;
      displayName = mainAccount.displayName || 'Cuenta main';
    }
    
    const [icon, masked] = await Promise.all([
      getAccountAvatarIcon(accountId, accessToken, discordUserId),
      shouldMaskDisplayName(discordUserId),
    ]);
    const iconURL = icon ?? getSlurpDefaultAvatarUrl();

    let finalName = displayName || 'Cuenta main';
    if (masked) {
      finalName = maskDisplayName(finalName);
    }

    return {
      name: finalName,
      iconURL,
    };
  } catch (error) {
    log.epic.error({ discordUserId, error }, 'Error en getMainAccountAuthor');
    return null;
  }
}
