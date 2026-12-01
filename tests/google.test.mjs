import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createGoogleProvider } from '../server/google.js';
import config from '../scheduling.config.js';

const env = {
  GOOGLE_CLIENT_ID: 'client-id', GOOGLE_CLIENT_SECRET: 'secret', GOOGLE_REFRESH_TOKEN: 'refresh-token-abcdef',
  GOOGLE_CALENDAR_ID: 'primary', GOOGLE_BUSY_CALENDAR_IDS: 'family@group.calendar.google.com',
};
let calls;
const realFetch = globalThis.fetch;

beforeEach(() => {
  calls = [];
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    calls.push({ url: u, init });
    const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
    if (u.startsWith('https://oauth2.googleapis.com/token')) return json({ access_token: 'access-123', expires_in: 3600 });
    if (u.endsWith('/freeBusy')) {
      return json({ calendars: {
        primary: { busy: [{ start: '2026-12-07T15:00:00Z', end: '2026-12-07T16:00:00Z' }] },
        'family@group.calendar.google.com': { busy: [{ start: '2026-12-08T18:00:00Z', end: '2026-12-08T19:00:00Z' }] },
      } });
    }
    if (u.includes('/calendars/primary/events')) return json({ id: 'evt-1', hangoutLink: 'https://meet.google.com/abc-defg-hij' });
    return json({ error: 'unexpected' }, 500);
  };
});
afterEach(() => { globalThis.fetch = realFetch; });

test('reads free/busy from the booking calendar and extra calendars', async () => {
  const provider = createGoogleProvider(env);
  const busy = await provider.getBusy(new Date('2026-12-07T05:00:00Z'), new Date('2026-12-14T05:00:00Z'));
  assert.equal(busy.length, 2);
  const fb = calls.find((c) => c.url.endsWith('/freeBusy'));
  assert.equal(fb.init.headers.authorization, 'Bearer access-123');
  assert.deepEqual(JSON.parse(fb.init.body).items, [{ id: 'primary' }, { id: 'family@group.calendar.google.com' }]);
});

test('creates the event with the client invited and a Meet link for video', async () => {
  const provider = createGoogleProvider(env);
  const result = await provider.createBooking({
    firstName: 'Ada', lastName: 'Lovelace', email: 'ada@example.com', topic: 'Real Estate', meetingType: 'video',
    start: '2026-12-07T19:00:00.000Z', end: '2026-12-07T20:00:00.000Z', location: '', description: 'details',
  }, config);
  assert.deepEqual(result, { id: 'evt-1', videoLink: 'https://meet.google.com/abc-defg-hij' });
  const ev = calls.find((c) => c.url.includes('/events'));
  const url = new URL(ev.url);
  assert.equal(url.searchParams.get('sendUpdates'), 'all');
  assert.equal(url.searchParams.get('conferenceDataVersion'), '1');
  const body = JSON.parse(ev.init.body);
  assert.deepEqual(body.attendees, [{ email: 'ada@example.com', displayName: 'Ada Lovelace' }]);
  assert.equal(body.conferenceData.createRequest.conferenceSolutionKey.type, 'hangoutsMeet');
  assert.equal(body.start.timeZone, 'America/Detroit');
});

test('surfaces calendar permission problems instead of showing false availability', async () => {
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.startsWith('https://oauth2.googleapis.com/token')) return new Response(JSON.stringify({ access_token: 'a', expires_in: 3600 }));
    return new Response(JSON.stringify({ calendars: { primary: { errors: [{ reason: 'notFound' }] } } }));
  };
  const provider = createGoogleProvider({ ...env, GOOGLE_REFRESH_TOKEN: 'another-token-xyz' });
  await assert.rejects(() => provider.getBusy(new Date(), new Date(Date.now() + 86_400_000)), /free\/busy error/);
});

test('refuses to start without credentials', () => {
  assert.throws(() => createGoogleProvider({}), /GOOGLE_CLIENT_ID/);
});
