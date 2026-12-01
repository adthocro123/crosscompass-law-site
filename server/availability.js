// Availability engine: turns office hours + calendar busy times into bookable slots.
// Pure functions, no I/O, so it runs the same in Node, Cloudflare Workers and tests.

export const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const formatterCache = new Map();
function partsFormatter(timeZone) {
  let f = formatterCache.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatterCache.set(timeZone, f);
  }
  return f;
}

/** Wall-clock parts of an instant in a time zone. */
export function zonedParts(date, timeZone) {
  const p = {};
  for (const { type, value } of partsFormatter(timeZone).formatToParts(date)) p[type] = value;
  return {
    year: Number(p.year),
    month: Number(p.month),
    day: Number(p.day),
    hour: Number(p.hour) % 24,
    minute: Number(p.minute),
    second: Number(p.second),
  };
}

/** Offset of `timeZone` from UTC at `date`, in minutes (e.g. -300 for EST). */
export function offsetMinutes(date, timeZone) {
  const p = zonedParts(date, timeZone);
  const wall = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  const instant = Math.floor(date.getTime() / 1000) * 1000;
  return Math.round((wall - instant) / MINUTE);
}

/** The UTC instant for a wall-clock time in `timeZone`. DST-safe. */
export function zonedToUtc({ year, month, day, hour = 0, minute = 0 }, timeZone) {
  const guess = Date.UTC(year, month - 1, day, hour, minute);
  const first = offsetMinutes(new Date(guess), timeZone);
  let ts = guess - first * MINUTE;
  const second = offsetMinutes(new Date(ts), timeZone);
  if (second !== first) ts = guess - second * MINUTE;
  return new Date(ts);
}

export const dateKey = ({ year, month, day }) =>
  `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;

/** Calendar-date arithmetic (no time zone involved). */
export function addDays({ year, month, day }, n) {
  const d = new Date(Date.UTC(year, month - 1, day + n, 12));
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

export function weekdayOf({ year, month, day }) {
  return WEEKDAYS[new Date(Date.UTC(year, month - 1, day, 12)).getUTCDay()];
}

function parseHHMM(value) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(value).trim());
  if (!m) throw new Error(`Invalid time "${value}" in scheduling config (use "HH:MM")`);
  const hour = Number(m[1]);
  const minute = Number(m[2]);
  if (hour > 24 || minute > 59) throw new Error(`Invalid time "${value}" in scheduling config`);
  return { hour, minute };
}

/** Every candidate start time for one calendar date, before busy times are removed. */
function candidatesFor(date, config) {
  const ranges = config.weeklyHours[weekdayOf(date)] || [];
  const duration = config.durationMinutes * MINUTE;
  const step = config.slotStepMinutes * MINUTE;
  const out = [];
  for (const [open, close] of ranges) {
    const start = zonedToUtc({ ...date, ...parseHHMM(open) }, config.timeZone).getTime();
    const end = zonedToUtc({ ...date, ...parseHHMM(close) }, config.timeZone).getTime();
    for (let t = start; t + duration <= end; t += step) out.push(t);
  }
  return out;
}

/** Monday-start week for a calendar date. */
function startOfWeek(date) {
  const idx = new Date(Date.UTC(date.year, date.month - 1, date.day, 12)).getUTCDay(); // 0 = Sunday
  return addDays(date, -((idx + 6) % 7));
}

/**
 * The span of calendar dates the booking board covers: whole weeks, starting
 * with the week that holds the first bookable time (so a late Friday visitor
 * doesn't see a week that is entirely in the past).
 */
export function bookingRange(config, now = new Date()) {
  const today = zonedParts(now, config.timeZone);
  const earliest = now.getTime() + config.minimumNoticeHours * HOUR;
  const closed = new Set(config.closedDates || []);
  let first = { year: today.year, month: today.month, day: today.day };
  for (let i = 0; i < 21; i++) {
    const d = addDays(first, 0);
    if (!closed.has(dateKey(d)) && candidatesFor(d, config).some((t) => t >= earliest)) break;
    first = addDays(first, 1);
  }
  const start = startOfWeek(first);
  const weeks = Math.max(1, config.weeksShown || 4);
  const end = addDays(start, weeks * 7); // exclusive
  return {
    start,
    end,
    timeMin: zonedToUtc({ ...start, hour: 0, minute: 0 }, config.timeZone),
    timeMax: zonedToUtc({ ...end, hour: 0, minute: 0 }, config.timeZone),
  };
}

/**
 * Bookable slots per day.
 * @param config  scheduling config
 * @param busy    [{start, end}] ISO strings or Dates from the calendar
 * @param now     current time
 * @returns {Array<{date, weekday, status, slots: Array<{start, end}>}>}
 *   status: 'open' | 'full' (hours exist but all taken) | 'past' (too soon) |
 *           'closed' (holiday / closed date) | 'off' (no hours that weekday)
 */
export function computeAvailability(config, busy, now = new Date(), range = bookingRange(config, now)) {
  const duration = config.durationMinutes * MINUTE;
  const buffer = (config.bufferMinutes || 0) * MINUTE;
  const earliest = now.getTime() + config.minimumNoticeHours * HOUR;
  const closed = new Set(config.closedDates || []);
  const blocks = (busy || [])
    .map((b) => [new Date(b.start).getTime() - buffer, new Date(b.end).getTime() + buffer])
    .filter(([s, e]) => Number.isFinite(s) && Number.isFinite(e) && e > s)
    .sort((a, b) => a[0] - b[0]);

  const days = [];
  const totalDays = Math.round(
    (Date.UTC(range.end.year, range.end.month - 1, range.end.day) -
      Date.UTC(range.start.year, range.start.month - 1, range.start.day)) / DAY,
  );
  for (let i = 0; i < totalDays; i++) {
    const date = addDays(range.start, i);
    const key = dateKey(date);
    const weekday = weekdayOf(date);
    const day = { date: key, weekday, status: 'open', slots: [] };
    days.push(day);

    const candidates = candidatesFor(date, config);
    if (!candidates.length) { day.status = 'off'; continue; }
    if (closed.has(key)) { day.status = 'closed'; continue; }

    const future = candidates.filter((t) => t >= earliest);
    if (!future.length) { day.status = 'past'; continue; }

    for (const t of future) {
      const end = t + duration;
      if (blocks.some(([s, e]) => s < end && e > t)) continue;
      day.slots.push({ start: new Date(t).toISOString(), end: new Date(end).toISOString() });
    }
    if (!day.slots.length) day.status = 'full';
  }
  return days;
}

/** Is `startISO` a currently bookable slot? Returns the slot or null. */
export function findSlot(days, startISO) {
  const t = new Date(startISO).getTime();
  if (!Number.isFinite(t)) return null;
  for (const day of days) {
    for (const slot of day.slots) if (new Date(slot.start).getTime() === t) return slot;
  }
  return null;
}
