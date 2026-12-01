// Demo calendar for local previews: realistic-looking busy times generated
// from the date (stable between reloads) plus anything booked while the
// server is running. Never use in production; nothing is sent anywhere.

import { addDays, dateKey, zonedParts, zonedToUtc } from './availability.js';

// cyrb53-style string hash feeding a mulberry32 generator: well mixed even for
// near-identical seeds like consecutive dates.
function seeded(str) {
  let h1 = 0xdeadbeef ^ 7;
  let h2 = 0x41c6ce57 ^ 7;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  let a = h1 >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const bookings = [];

export function createDemoProvider() {
  return {
    name: 'demo',
    demo: true,
    sendsInvitations: false,

    async getBusy(timeMin, timeMax, config) {
      const tz = config?.timeZone || 'America/Detroit';
      const busy = [];
      let d = zonedParts(timeMin, tz);
      d = { year: d.year, month: d.month, day: d.day };
      for (let i = 0; i < 70; i++) {
        const date = addDays(d, i);
        const startOfDay = zonedToUtc({ ...date, hour: 0 }, tz);
        if (startOfDay >= timeMax) break;
        const rand = seeded(dateKey(date));
        // About one weekday in eight is fully committed (court, closings).
        if (rand() < 0.12) {
          busy.push({ start: zonedToUtc({ ...date, hour: 8 }, tz), end: zonedToUtc({ ...date, hour: 18 }, tz) });
          continue;
        }
        const meetings = Math.floor(rand() * 4); // 0-3 existing appointments
        for (let m = 0; m < meetings; m++) {
          const startHalfHour = 18 + Math.floor(rand() * 15); // 9:00 to 16:00
          const length = [1, 2, 2, 3, 4][Math.floor(rand() * 5)]; // 30 min to 2 h
          const hour = Math.floor(startHalfHour / 2);
          const minute = (startHalfHour % 2) * 30;
          const start = zonedToUtc({ ...date, hour, minute }, tz);
          busy.push({ start, end: new Date(start.getTime() + length * 30 * 60_000) });
        }
      }
      for (const b of bookings) busy.push(b);
      return busy.map((b) => ({ start: new Date(b.start).toISOString(), end: new Date(b.end).toISOString() }));
    },

    async createBooking(booking) {
      bookings.push({ start: booking.start, end: booking.end });
      return { id: `demo-${Date.now().toString(36)}`, videoLink: null };
    },
  };
}
