/** Shape of a "get everything" run. It happens in the core; the bot only shows it. */

export type PirateStop = 'closed' | 'spent' | 'rateLimited' | 'unknown' | 'rejected' | 'refused' | 'user';

export interface PirateRunItem { name: string; price: number }

export interface PirateRun {
  /** Offers asked for so far and in total. */
  done: number;
  total: number;
  claimed: PirateRunItem[];
  failed: PirateRunItem[];
  last: string | null;
  /** V-Bucks of the account after the last check. */
  vbucks: number | null;
  /** Why the rest was not tried; null when everything was. */
  stopped: PirateStop | null;
  finished: boolean;
}
