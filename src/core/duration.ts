/** Parses what people type for a duration: `45`, `45m`, `1h`, `1h 30m`, `1.5h`, `1:30`. Returns whole minutes (1 to 1440), or null. */
export function parseDuration(raw: string): number | null {
  const text = raw.trim().toLowerCase();
  if (!text) return null;
  let minutes: number;
  let m: RegExpExecArray | null;
  if ((m = /^(\d{1,2}):(\d{2})$/.exec(text))) minutes = Number(m[1]) * 60 + Number(m[2]);
  else if ((m = /^(\d+(?:\.\d+)?)\s*h(?:ours?|rs?)?(?:\s*(\d+)\s*m(?:in(?:ute)?s?)?)?$/.exec(text))) minutes = Math.round(Number(m[1]) * 60) + (m[2] ? Number(m[2]) : 0);
  else if ((m = /^(\d+)\s*(?:m|min|mins|minutes?)?$/.exec(text))) minutes = Number(m[1]);
  else return null;
  return Number.isInteger(minutes) && minutes >= 1 && minutes <= 1440 ? minutes : null;
}
