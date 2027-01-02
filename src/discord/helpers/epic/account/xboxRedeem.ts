/**
 * One-time Xbox / Microsoft Store purchase redemption (RedeemRealMoneyPurchases).
 *
 * Security & session-limit guarantees:
 * - Uses Microsoft Live Connect v1 device-code flow on demand.
 * - Never persists Microsoft, Xbox, or Epic tokens to MongoDB or disk.
 * - Always revokes the temporary Epic Xbox session in a `finally` block.
 */

import axios from 'axios';
import { endpoints } from '#helpers/core/endpoints.ts';
import { log } from '#helpers/core/logger.ts';

const MS_LEGACY_DEVICE_CODE = 'https://login.live.com/oauth20_connect.srf';
const MS_LEGACY_TOKEN = 'https://login.live.com/oauth20_token.srf';
const MS_LEGACY_SCOPE = 'service::user.auth.xboxlive.com::MBI_SSL';
const MS_XBOX_CLIENT_ID = '000000004C12AE6F';

const XBL_USER_AUTH = 'https://user.auth.xboxlive.com/user/authenticate';
const XSTS_AUTH = 'https://xsts.auth.xboxlive.com/xsts/authorize';
const EPIC_INTERNAL_RELYING_PARTY = 'http://epic.155d4e70-988e-44e2-b3e6-f618581704b8/';

const FORTNITE_XBOX_BASIC = Buffer.from(
  'cfaa14c4bf8744e3a5ef9a5d6c34558d:bcb0cd392fcd4e50a76ad4384c620543',
).toString('base64');

export interface XboxDeviceCodeStart {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  interval: number;
  expiresIn: number;
}

export interface XboxRedeemResult {
  epicDisplayName: string;
  grantedItems: string[];
  notificationsCount: number;
  sessionRevoked: boolean;
}

export type XboxRedeemErrorCode =
  | 'device_code_failed'
  | 'login_cancelled'
  | 'login_timeout'
  | 'login_denied'
  | 'xsts_failed'
  | 'epic_auth_failed'
  | 'redeem_failed';

export class XboxRedeemError extends Error {
  readonly code: XboxRedeemErrorCode;

  constructor(code: XboxRedeemErrorCode, message: string) {
    super(message);
    this.name = 'XboxRedeemError';
    this.code = code;
  }
}

export async function startXboxDeviceCode(): Promise<XboxDeviceCodeStart> {
  const body = new URLSearchParams({
    client_id: MS_XBOX_CLIENT_ID,
    scope: MS_LEGACY_SCOPE,
    response_type: 'device_code',
  });

  const res = await axios.post<{
    device_code?: string;
    user_code?: string;
    verification_uri?: string;
    interval?: number;
    expires_in?: number;
  }>(MS_LEGACY_DEVICE_CODE, body.toString(), {
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    timeout: 15_000,
  });

  const d = res.data;
  if (!d?.device_code || !d?.user_code || !d?.verification_uri) {
    throw new XboxRedeemError('device_code_failed', 'Unexpected Microsoft device-code response');
  }

  return {
    deviceCode: d.device_code,
    userCode: d.user_code,
    verificationUri: d.verification_uri,
    interval: Math.max(2, Number(d.interval) || 5),
    expiresIn: Math.min(300, Math.max(60, Number(d.expires_in) || 300)),
  };
}

function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new XboxRedeemError('login_cancelled', 'Cancelled'));
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new XboxRedeemError('login_cancelled', 'Cancelled'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export async function pollXboxDeviceCode(
  start: XboxDeviceCodeStart,
  signal: AbortSignal,
): Promise<string> {
  const deadline = Date.now() + start.expiresIn * 1000;
  let waitSec = start.interval;

  while (Date.now() < deadline) {
    await sleepAbortable(waitSec * 1000, signal);

    const body = new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
      client_id: MS_XBOX_CLIENT_ID,
      device_code: start.deviceCode,
    });

    const res = await axios.post<{ access_token?: string; error?: string }>(
      MS_LEGACY_TOKEN,
      body.toString(),
      {
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        timeout: 15_000,
        validateStatus: () => true,
      },
    );

    if (res.status >= 200 && res.status < 300 && res.data?.access_token) {
      return res.data.access_token;
    }

    const errCode = res.data?.error;
    if (errCode === 'authorization_pending') continue;
    if (errCode === 'slow_down') {
      waitSec += 5;
      continue;
    }
    if (errCode === 'authorization_declined') {
      throw new XboxRedeemError('login_denied', 'Microsoft login declined');
    }
    if (errCode === 'expired_token') {
      throw new XboxRedeemError('login_timeout', 'Microsoft device code expired');
    }
    throw new XboxRedeemError('device_code_failed', errCode || `HTTP ${res.status}`);
  }

  throw new XboxRedeemError('login_timeout', 'Microsoft device-code login timed out');
}

function summarizeGrantedItems(data: Record<string, any>): { items: string[]; notificationsCount: number } {
  const notifications = Array.isArray(data?.notifications) ? data.notifications : [];
  const items: string[] = [];

  for (const n of notifications) {
    const loot = Array.isArray(n?.lootResult?.items) ? n.lootResult.items : [];
    for (const entry of loot) {
      const type = typeof entry?.itemType === 'string' ? entry.itemType : '';
      const qty = typeof entry?.quantity === 'number' && entry.quantity > 1 ? ` ×${entry.quantity}` : '';
      if (type) items.push(`${type}${qty}`);
    }
  }

  return {
    items: [...new Set(items)].slice(0, 20),
    notificationsCount: notifications.length,
  };
}

export async function redeemXboxPurchasesOnce(
  msAccessToken: string,
  receiptId?: string | null,
): Promise<XboxRedeemResult> {
  let epicAccessToken: string | null = null;
  let sessionRevoked = false;

  try {
    // 1. Xbox Live User Token (raw MBI_SSL ticket, no "d=" prefix)
    const xblUserRes = await axios.post<{ Token?: string }>(
      XBL_USER_AUTH,
      {
        Properties: {
          AuthMethod: 'RPS',
          RpsTicket: msAccessToken,
          SiteName: 'user.auth.xboxlive.com',
        },
        RelyingParty: 'http://auth.xboxlive.com',
        TokenType: 'JWT',
      },
      { headers: { 'x-xbl-contract-version': '1' }, timeout: 15_000 },
    );

    const xblUserToken = xblUserRes.data?.Token;
    if (!xblUserToken) throw new XboxRedeemError('xsts_failed', 'Xbox user authentication returned no token');

    // 2. XSTS token for Epic's internal relying party
    const xstsRes = await axios.post<{
      Token?: string;
      XErr?: number;
      DisplayClaims?: { xui?: Array<{ uhs?: string }> };
    }>(
      XSTS_AUTH,
      {
        Properties: {
          SandboxId: 'RETAIL',
          UserTokens: [xblUserToken],
        },
        RelyingParty: EPIC_INTERNAL_RELYING_PARTY,
        TokenType: 'JWT',
      },
      {
        headers: { 'x-xbl-contract-version': '1' },
        timeout: 15_000,
        validateStatus: () => true,
      },
    );

    const xstsToken = xstsRes.data?.Token;
    const uhs = xstsRes.data?.DisplayClaims?.xui?.[0]?.uhs;
    if (!xstsToken || !uhs) {
      const xerr = xstsRes.data?.XErr;
      throw new XboxRedeemError('xsts_failed', xerr ? `XSTS XErr ${xerr}` : `HTTP ${xstsRes.status}`);
    }

    const xblHeader = `XBL3.0 x=${uhs};${xstsToken}`;

    // 3. Exchange XSTS header for a temporary Epic Xbox session
    const epicBody = new URLSearchParams({
      grant_type: 'external_auth',
      external_auth_type: 'xbl_xtoken',
      external_auth_token: xblHeader,
      token_type: 'eg1',
    });

    const epicRes = await axios.post<{
      access_token?: string;
      account_id?: string;
      displayName?: string;
    }>(endpoints.OAUTH_TOKEN, epicBody.toString(), {
      headers: {
        Authorization: `Basic ${FORTNITE_XBOX_BASIC}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      timeout: 15_000,
      validateStatus: () => true,
    });

    epicAccessToken = epicRes.data?.access_token ?? null;
    const accountId = epicRes.data?.account_id;
    if (!epicAccessToken || !accountId) {
      throw new XboxRedeemError('epic_auth_failed', `HTTP ${epicRes.status}`);
    }

    // 4. Redeem pending Microsoft Store purchases into common_core
    const redeemUrl = `${endpoints.MCP}/${encodeURIComponent(accountId)}/client/RedeemRealMoneyPurchases?profileId=common_core&rvn=-1`;
    const redeemRes = await axios.post<Record<string, any>>(
      redeemUrl,
      {
        appStore: 'MicrosoftStore',
        authTokens: [xblHeader],
        receiptIds: receiptId?.trim() ? [receiptId.trim()] : [],
        refreshType: 'ForceAll',
        verifierModeOverride: 'DefaultToConfig',
        purchaseCorrelationId: '',
      },
      {
        headers: {
          Authorization: `Bearer ${epicAccessToken}`,
          'Content-Type': 'application/json',
        },
        timeout: 20_000,
        validateStatus: () => true,
      },
    );

    if (redeemRes.status < 200 || redeemRes.status >= 300) {
      throw new XboxRedeemError('redeem_failed', `HTTP ${redeemRes.status}`);
    }

    const { items, notificationsCount } = summarizeGrantedItems(redeemRes.data ?? {});
    const epicDisplayName = epicRes.data?.displayName ?? accountId;

    // Revoke the temporary Epic Xbox session before returning so we report the real status.
    if (epicAccessToken) {
      const tok = epicAccessToken;
      epicAccessToken = null;
      sessionRevoked = await revokeTempEpicSession(tok);
    }

    return {
      epicDisplayName,
      grantedItems: items,
      notificationsCount,
      sessionRevoked,
    };
  } finally {
    // Safety net: revoke if an error occurred before normal completion.
    if (epicAccessToken) {
      const tok = epicAccessToken;
      epicAccessToken = null;
      await revokeTempEpicSession(tok);
    }
  }
}

async function revokeTempEpicSession(token: string): Promise<boolean> {
  try {
    const killRes = await axios.delete(
      `${endpoints.OAUTH_TOKEN_KILL}/${encodeURIComponent(token)}`,
      {
        headers: { Authorization: `Bearer ${token}` },
        timeout: 10_000,
        validateStatus: () => true,
      },
    );
    return killRes.status === 204 || (killRes.status >= 200 && killRes.status < 300);
  } catch (err: unknown) {
    log.epic.warn({ err: (err as Error)?.message }, '[xboxRedeem] Failed to revoke temp Epic session');
    return false;
  }
}
