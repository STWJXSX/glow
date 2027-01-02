/** Decides which DM a Crew subscription needs now. */

import type { CrewStatus } from './crewStatus.ts';

export type CrewNoticeKind = 'rewards' | 'renewing' | 'ending';
export interface CrewNoticeState { rewardsAt?: Date | null; warnedEnd?: Date; checkedAt?: Date }

const DAY_MS = 24 * 60 * 60_000;
export const WARN_DAYS = 3;
/** A renewal can take a while to be charged. */
const GRACE_MS = 3 * DAY_MS;

/** The account is only read once a day, or when its rewards should be out. */
export function crewNoticeDue(state: CrewNoticeState, now = Date.now()): boolean {
  return !state.checkedAt || now - state.checkedAt.getTime() >= DAY_MS - 60 * 60_000
    || (!!state.rewardsAt && state.rewardsAt.getTime() <= now);
}

/** `next` is null when there is nothing left to watch. */
export function crewNotices(
  state: CrewNoticeState, crew: CrewStatus | null, now = Date.now(),
): { send: CrewNoticeKind[]; next: CrewNoticeState | null } {
  if (!crew || crew.end + GRACE_MS <= now) return { send: [], next: null };
  const send: CrewNoticeKind[] = [];
  const next: CrewNoticeState = {
    checkedAt: new Date(now), rewardsAt: crew.nextRewards && crew.nextRewards > now ? new Date(crew.nextRewards) : null,
    ...(state.warnedEnd ? { warnedEnd: state.warnedEnd } : {}),
  };
  if (!crew.active) return { send, next: { ...next, rewardsAt: state.rewardsAt && state.rewardsAt.getTime() > now ? state.rewardsAt : null } };
  if (state.rewardsAt && state.rewardsAt.getTime() <= now) send.push('rewards');
  if (crew.autoRenew !== null && crew.end - now <= WARN_DAYS * DAY_MS && state.warnedEnd?.getTime() !== crew.end) {
    send.push(crew.autoRenew ? 'renewing' : 'ending');
    next.warnedEnd = new Date(crew.end);
  }
  return { send, next };
}
