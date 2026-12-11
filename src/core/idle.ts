/**
 * Decides when a running timer has been left on while nobody was working. VS Code-independent: the
 * editor reports activity and a clock reading, this answers.
 */

/** A gap in the extension's own heartbeat larger than this means the computer slept. */
export const SLEEP_GAP_MS = 2 * 60_000;

export interface IdleState { lastActivity: number; lastTick: number }

export const startIdle = (now: number): IdleState => ({ lastActivity: now, lastTick: now });

export const recordActivity = (s: IdleState, now: number): IdleState => ({ ...s, lastActivity: now });

/**
 * Called on every heartbeat. Returns the idle period (in whole minutes) once it is longer than
 * `thresholdMinutes`, or null. A heartbeat that arrives long after the last one means the machine
 * slept, and counts as idle since the last sign of life.
 */
export function checkIdle(s: IdleState, now: number, thresholdMinutes: number): { state: IdleState; idleMinutes: number | null } {
  if (thresholdMinutes <= 0) return { state: { ...s, lastTick: now }, idleMinutes: null };
  const slept = now - s.lastTick > SLEEP_GAP_MS;
  const since = slept ? s.lastTick : s.lastActivity;
  const minutes = Math.floor((now - since) / 60_000);
  return { state: { ...s, lastTick: now }, idleMinutes: minutes >= thresholdMinutes ? minutes : null };
}

/** Minutes left of an entry after the idle time is taken off. 0 means nothing worth keeping. */
export const minutesAfterDiscard = (entryMinutes: number, idleMinutes: number): number => Math.max(0, entryMinutes - idleMinutes);
