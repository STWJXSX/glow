/**
 * Internal client to WebPlatform's POST /internal/premium/create-checkout.
 * Generates real, fraud-proof Polar / PayPal / Crypto payment links bound to the ticket owner's discordId.
 */

import { log } from '../helpers/core/logger.ts';

const TIMEOUT_MS = 15_000;

export type TicketPayProvider = 'polar' | 'paypal' | 'nowpayments';

export interface TicketCheckoutResponse {
  provider: TicketPayProvider;
  code: string;
  checkoutUrl?: string;
  orderId?: string;
  paymentId?: string;
  payAddress?: string;
  payAmount?: number;
  coinSymbol?: string;
  coinLabel?: string;
  coinNetwork?: string;
  planId: string;
  planLabel: string;
  priceEUR: number;
}

export class TicketCheckoutError extends Error {
  public readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

function webBase(): string {
  const explicit = process.env.GLOW_WEB_INTERNAL_URL || process.env.WEBPLATFORM_BASE;
  if (explicit?.trim()) return explicit.trim().replace(/\/$/, '');
  return `http://web:${process.env.WEB_PORT || '3000'}`;
}

export async function createTicketCheckout(params: {
  discordId: string;
  discordTag?: string | null;
  planId: string;
  provider: TicketPayProvider;
  payCurrency?: string | null;
  ticketChannelId: string;
}): Promise<TicketCheckoutResponse> {
  const secret = process.env.GLOW_INTERNAL_API_SECRET?.trim();

  let res: Response;
  try {
    res = await fetch(`${webBase()}/internal/premium/create-checkout`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(secret ? { Authorization: `Bearer ${secret}` } : {}),
      },
      body: JSON.stringify(params),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    log.events.error({ err }, '[ticketCheckout] WebPlatform unreachable');
    throw new TicketCheckoutError('Payment server temporarily unreachable. Please use https://glowhaven.site/premium.', 503);
  }

  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    throw new TicketCheckoutError(String(data.error ?? `HTTP ${res.status}`), res.status);
  }
  return data as unknown as TicketCheckoutResponse;
}
