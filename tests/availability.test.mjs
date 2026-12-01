import { test } from 'node:test';
import assert from 'node:assert/strict';
import baseConfig from '../scheduling.config.js';
import { zonedToUtc, computeAvailability, bookingRange, findSlot } from '../server/availability.js';

const config = { ...baseConfig, closedDates: ['2026-12-24', '2026-12-25'] };
const at = (iso) => new Date(iso);
const day = (days, key) => days.find((d) => d.date === key);
const etTime = (iso) => new Intl.DateTimeFormat('en-US', { timeZone: 'America/Detroit', hour: 'numeric', minute: '2-digit' }).format(new Date(iso));

test('converts office time to UTC across daylight saving changes', () => {
  assert.equal(zonedToUtc({ year: 2026, month: 3, day: 6, hour: 9 }, 'America/Detroit').toISOString(), '2026-03-06T14:00:00.000Z');
  assert.equal(zonedToUtc({ year: 2026, month: 3, day: 9, hour: 9 }, 'America/Detroit').toISOString(), '2026-03-09T13:00:00.000Z');
  assert.equal(zonedToUtc({ year: 2026, month: 11, day: 2, hour: 9 }, 'America/Detroit').toISOString(), '2026-11-02T14:00:00.000Z');
});

test('an open weekday offers every start time inside office hours', () => {
  const now = at('2026-12-04T15:00:00Z'); // Friday 10am ET
  const days = computeAvailability(config, [], now);
  const monday = day(days, '2026-12-07');
  assert.equal(monday.status, 'open');
  assert.deepEqual(monday.slots.map((s) => etTime(s.start)), [
    '9:00 AM', '9:30 AM', '10:00 AM', '10:30 AM', '11:00 AM',
    '1:00 PM', '1:30 PM', '2:00 PM', '2:30 PM', '3:00 PM', '3:30 PM', '4:00 PM',
  ]);
  assert.equal(new Date(monday.slots[0].end) - new Date(monday.slots[0].start), 60 * 60_000);
});

test('busy calendar time plus buffer removes overlapping starts', () => {
  const now = at('2026-12-04T15:00:00Z');
  const busy = [{ start: '2026-12-07T15:00:00Z', end: '2026-12-07T16:00:00Z' }]; // Mon 10-11am ET
  const monday = day(computeAvailability(config, busy, now), '2026-12-07');
  // 15-minute buffer blocks 9:45-11:15, so every morning start overlaps.
  assert.deepEqual(monday.slots.map((s) => etTime(s.start)), ['1:00 PM', '1:30 PM', '2:00 PM', '2:30 PM', '3:00 PM', '3:30 PM', '4:00 PM']);
});

test('a fully busy day is reported as full', () => {
  const now = at('2026-12-04T15:00:00Z');
  const busy = [{ start: '2026-12-08T13:00:00Z', end: '2026-12-08T23:00:00Z' }];
  assert.equal(day(computeAvailability(config, busy, now), '2026-12-08').status, 'full');
});

test('minimum notice hides times that are too soon', () => {
  const now = at('2026-12-07T14:00:00Z'); // Monday 9:00 ET
  const days = computeAvailability(config, [], now);
  assert.equal(day(days, '2026-12-07').status, 'past');
  assert.equal(etTime(day(days, '2026-12-08').slots[0].start), '9:00 AM'); // exactly 24h later is allowed
});

test('weekends are off and closed dates are closed', () => {
  const now = at('2026-12-14T15:00:00Z');
  const days = computeAvailability(config, [], now);
  assert.equal(day(days, '2026-12-19').status, 'off');
  assert.equal(day(days, '2026-12-24').status, 'closed');
  assert.equal(day(days, '2026-12-25').status, 'closed');
});

test('the board starts on the Monday of the first bookable week and spans whole weeks', () => {
  const friday = at('2026-12-04T22:00:00Z'); // Friday 5pm ET: nothing left this week
  const range = bookingRange(config, friday);
  assert.deepEqual(range.start, { year: 2026, month: 12, day: 7 });
  const days = computeAvailability(config, [], friday, range);
  assert.equal(days.length, config.weeksShown * 7);
  assert.equal(days[0].weekday, 'monday');
});

test('findSlot only accepts exact open start times', () => {
  const now = at('2026-12-04T15:00:00Z');
  const days = computeAvailability(config, [], now);
  assert.ok(findSlot(days, '2026-12-07T14:00:00.000Z'));
  assert.equal(findSlot(days, '2026-12-07T14:10:00.000Z'), null);
  assert.equal(findSlot(days, 'not a date'), null);
});
