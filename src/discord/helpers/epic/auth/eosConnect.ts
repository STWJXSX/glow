/**
 * Shared EOS Connect token exchange (Fortnite deployment).
 * Turns a Fortnite `eg1` access token into an EOS Connect bearer token + `productUserId`.
 */

import axios from 'axios';
import crypto from 'node:crypto';
import { endpoints } from '#helpers/core/endpoints.ts';
import { getEosSdkVersion, getEosUserAgent } from '#helpers/epic/auth/epicUserAgent.ts';

export const EOS_DEPLOYMENT_ID = '62a9473a2dca46b29ccf17577fcf42d7';

const FORTNITE_EOS_CLIENT_BASIC = Buffer.from(
  'ec684b8c687f479fadea3cb2ad83f5c6:e1f31c211f28413186262d37a13fc84d',
).toString('base64');

export interface EosConnectSession {
  accessToken: string;
  productUserId: string;
}

export async function createEosConnectSession(
  fortniteEg1AccessToken: string,
  timeout = 10_000,
): Promise<EosConnectSession | null> {
  const body = new URLSearchParams({
    grant_type: 'external_auth',
    external_auth_type: 'epicgames_access_token',
    external_auth_token: fortniteEg1AccessToken,
    deployment_id: EOS_DEPLOYMENT_ID,
    nonce: crypto.randomBytes(16).toString('hex'),
  });

  const res = await axios.post<{ access_token?: string; product_user_id?: string }>(
    endpoints.EOS_CONNECT_TOKEN,
    body.toString(),
    {
      headers: {
        Authorization: `Basic ${FORTNITE_EOS_CLIENT_BASIC}`,
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
        'X-EOS-Version': getEosSdkVersion(),
        'User-Agent': getEosUserAgent(),
      },
      timeout,
    },
  );

  const accessToken = res.data?.access_token;
  const productUserId = res.data?.product_user_id;
  if (!accessToken || !productUserId) return null;
  return { accessToken, productUserId };
}
