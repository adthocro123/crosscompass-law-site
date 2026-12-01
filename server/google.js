// Google Calendar connector (Google Workspace).
// Uses an OAuth refresh token for the firm's own Google account, so it can read
// free/busy across calendars and add bookings with the client as a guest.
// Google then emails the client a normal calendar invitation.
// Only `fetch` is used, so this runs on Cloudflare Workers, Netlify, Vercel or Node.

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const API = 'https://www.googleapis.com/calendar/v3';

export const GOOGLE_SCOPES = [
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/calendar.freebusy',
];

const tokenCache = new Map();

async function accessToken(env) {
  const cacheKey = env.GOOGLE_CLIENT_ID + env.GOOGLE_REFRESH_TOKEN?.slice(-12);
  const cached = tokenCache.get(cacheKey);
  if (cached && Date.now() < cached.expires - 60_000) return cached.token;

  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET,
      refresh_token: env.GOOGLE_REFRESH_TOKEN,
      grant_type: 'refresh_token',
    }),
  });
  if (!res.ok) throw new Error(`Google token request failed (${res.status}): ${await res.text()}`);
  const data = await res.json();
  tokenCache.set(cacheKey, { token: data.access_token, expires: Date.now() + data.expires_in * 1000 });
  return data.access_token;
}

async function api(env, path, { method = 'GET', body, query } = {}) {
  const token = await accessToken(env);
  const url = new URL(API + path);
  for (const [k, v] of Object.entries(query || {})) url.searchParams.set(k, v);
  const res = await fetch(url, {
    method,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(`Google Calendar ${method} ${path} failed (${res.status}): ${await res.text()}`);
  return res.status === 204 ? null : res.json();
}

export function googleConfigured(env) {
  return Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET && env.GOOGLE_REFRESH_TOKEN);
}

export function createGoogleProvider(env) {
  if (!googleConfigured(env)) {
    throw new Error('Google Calendar is selected but GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET or GOOGLE_REFRESH_TOKEN is missing.');
  }
  const calendarId = env.GOOGLE_CALENDAR_ID || 'primary';
  const busyCalendars = [
    calendarId,
    ...String(env.GOOGLE_BUSY_CALENDAR_IDS || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  ];

  return {
    name: 'google',
    demo: false,
    sendsInvitations: true,

    /** Busy intervals across the booking calendar and any extra calendars. */
    async getBusy(timeMin, timeMax) {
      const data = await api(env, '/freeBusy', {
        method: 'POST',
        body: {
          timeMin: timeMin.toISOString(),
          timeMax: timeMax.toISOString(),
          items: [...new Set(busyCalendars)].map((id) => ({ id })),
        },
      });
      const busy = [];
      for (const [id, cal] of Object.entries(data.calendars || {})) {
        if (cal.errors?.length) throw new Error(`Google free/busy error for ${id}: ${JSON.stringify(cal.errors)}`);
        busy.push(...(cal.busy || []));
      }
      return busy;
    },

    /** Put the consultation on the calendar and invite the client. */
    async createBooking(booking, config) {
      const event = {
        summary: `Cross + Compass consultation — ${booking.firstName} ${booking.lastName}`,
        description: booking.description,
        start: { dateTime: booking.start, timeZone: config.timeZone },
        end: { dateTime: booking.end, timeZone: config.timeZone },
        attendees: [{ email: booking.email, displayName: `${booking.firstName} ${booking.lastName}` }],
        guestsCanInviteOthers: false,
        guestsCanModify: false,
        reminders: { useDefault: true },
        extendedProperties: {
          private: { source: 'website-scheduler', topic: booking.topic || '', meetingType: booking.meetingType },
        },
      };
      if (booking.location) event.location = booking.location;
      if (booking.meetingType === 'video') {
        event.conferenceData = {
          createRequest: { requestId: crypto.randomUUID(), conferenceSolutionKey: { type: 'hangoutsMeet' } },
        };
      }
      const created = await api(env, `/calendars/${encodeURIComponent(calendarId)}/events`, {
        method: 'POST',
        query: { sendUpdates: 'all', conferenceDataVersion: '1' },
        body: event,
      });
      const video =
        created.hangoutLink ||
        created.conferenceData?.entryPoints?.find((e) => e.entryPointType === 'video')?.uri ||
        null;
      return { id: created.id, videoLink: video };
    },
  };
}
