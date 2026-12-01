import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleAvailability, handleBook } from '../server/handlers.js';

const env = { CALENDAR_PROVIDER: 'demo' };
const book = (body, headers = {}) =>
  handleBook(new Request('http://test/api/book', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) }), env);
const person = { firstName: 'Ada', lastName: 'Lovelace', email: 'ada@example.com', phone: '231-555-0100', topic: 'Estate Planning', message: 'Planning question', meetingType: 'office' };

async function firstOpenSlot() {
  const res = await handleAvailability(new Request('http://test/api/availability'), env);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.ok(Array.isArray(data.days) && data.days.length >= 7);
  return data.days.flatMap((d) => d.slots)[0];
}

test('availability is refused (503) when no calendar is configured', async () => {
  const res = await handleAvailability(new Request('http://test/api/availability'), {});
  assert.equal(res.status, 503);
});

test('books an open time once, then reports it as taken', async () => {
  const slot = await firstOpenSlot();
  const ok = await book({ ...person, start: slot.start });
  assert.equal(ok.status, 200);
  const body = await ok.json();
  assert.equal(body.ok, true);
  assert.equal(body.booking.start, slot.start);
  const again = await book({ ...person, start: slot.start }, { 'x-forwarded-for': '10.0.0.2' });
  assert.equal(again.status, 409);
});

test('rejects invalid details with field-level errors', async () => {
  const slot = await firstOpenSlot();
  const res = await book({ ...person, email: 'nope', message: '', start: slot.start }, { 'x-forwarded-for': '10.0.0.3' });
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.equal(body.fields.email, 'invalid');
  assert.equal(body.fields.message, 'required');
});

test('a phone consultation requires a phone number', async () => {
  const slot = await firstOpenSlot();
  const res = await book({ ...person, phone: '', meetingType: 'phone', start: slot.start }, { 'x-forwarded-for': '10.0.0.4' });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).fields.phone, 'required');
});

test('a filled honeypot field is rejected', async () => {
  const slot = await firstOpenSlot();
  const res = await book({ ...person, start: slot.start, website: 'http://spam.example' }, { 'x-forwarded-for': '10.0.0.5' });
  assert.equal(res.status, 400);
});

test('times outside office hours cannot be booked', async () => {
  const res = await book({ ...person, start: '2030-01-01T03:00:00.000Z' }, { 'x-forwarded-for': '10.0.0.6' });
  assert.equal(res.status, 409);
});

test('cross-origin access is granted only to configured sites', async () => {
  const { handleApi } = await import('../server/handlers.js');
  const env2 = { CALENDAR_PROVIDER: 'demo', ALLOWED_ORIGINS: 'https://adthocro123.github.io, https://www.crosscompasslaw.com' };
  const req = (path, init = {}, origin = 'https://adthocro123.github.io') =>
    handleApi(new Request(`http://api.test${path}`, { ...init, headers: { origin, ...(init.headers || {}) } }), env2);

  const preflight = await req('/api/book', { method: 'OPTIONS' });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), 'https://adthocro123.github.io');
  assert.match(preflight.headers.get('access-control-allow-headers'), /content-type/);

  const avail = await req('/api/availability');
  assert.equal(avail.status, 200);
  assert.equal(avail.headers.get('access-control-allow-origin'), 'https://adthocro123.github.io');

  const stranger = await req('/api/availability', {}, 'https://evil.example');
  assert.equal(stranger.headers.get('access-control-allow-origin'), null);
  assert.equal((await req('/api/book', { method: 'OPTIONS' }, 'https://evil.example')).status, 403);
  assert.equal((await req('/api/nope')).status, 404);
});
