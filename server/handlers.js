// HTTP handlers for the scheduling API. Standard Request -> Response, so the
// same code serves Cloudflare Pages Functions and the local dev server.
//
//   GET  /api/availability  -> every open consultation time for the coming weeks
//   POST /api/book          -> books one time (re-checked against the live calendar)
//
// handleApi() routes both and adds CORS for sites hosted elsewhere (ALLOWED_ORIGINS).

import config from '../scheduling.config.js';
import { bookingRange, computeAvailability, findSlot } from './availability.js';
import { createGoogleProvider } from './google.js';
import { createDemoProvider } from './demo.js';

const demoProvider = createDemoProvider();

export function getProvider(env) {
  const name = String(env.CALENDAR_PROVIDER || '').trim().toLowerCase();
  if (name === 'google') return createGoogleProvider(env);
  if (name === 'demo') return demoProvider;
  return null;
}

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });

function providerOr503(env) {
  try {
    const provider = getProvider(env);
    if (!provider) return { response: json({ error: 'scheduling_unavailable' }, 503) };
    return { provider };
  } catch (err) {
    console.error('[scheduler] provider setup failed:', err.message);
    return { response: json({ error: 'scheduling_unavailable' }, 503) };
  }
}

export async function handleAvailability(request, env = {}) {
  const { provider, response } = providerOr503(env);
  if (response) return response;
  const now = new Date();
  try {
    const range = bookingRange(config, now);
    const busy = await provider.getBusy(range.timeMin, range.timeMax, config);
    const days = computeAvailability(config, busy, now, range);
    return json({
      timeZone: config.timeZone,
      timeZoneLabel: config.timeZoneLabel,
      durationMinutes: config.durationMinutes,
      meetingTypes: config.meetingTypes,
      days,
      generatedAt: now.toISOString(),
      demo: Boolean(provider.demo),
      sendsInvitations: Boolean(provider.sendsInvitations),
      turnstileSiteKey: env.TURNSTILE_SITE_KEY || null,
    });
  } catch (err) {
    console.error('[scheduler] availability failed:', err.message);
    return json({ error: 'calendar_unavailable' }, 502);
  }
}

// ---------------------------------------------------------------------------

const clean = (value, max) =>
  typeof value === 'string'
    ? value.replace(/[\u0000-\u0009\u000B-\u001F\u007F]/g, '').trim().slice(0, max)
    : '';

export function validateBooking(body) {
  const data = {
    firstName: clean(body.firstName, 80),
    lastName: clean(body.lastName, 80),
    email: clean(body.email, 254),
    phone: clean(body.phone, 40),
    topic: clean(body.topic, 80),
    message: clean(body.message, 4000),
    meetingType: clean(body.meetingType, 20),
    start: clean(body.start, 40),
  };
  const errors = {};
  if (!data.firstName) errors.firstName = 'required';
  if (!data.lastName) errors.lastName = 'required';
  if (!data.email) errors.email = 'required';
  else if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(data.email)) errors.email = 'invalid';
  if (data.phone && !/^[0-9+().\-\s/x#*]{7,40}$/i.test(data.phone)) errors.phone = 'invalid';
  if (data.meetingType === 'phone' && !data.phone) errors.phone = 'required';
  if (data.topic && !config.topics.includes(data.topic)) errors.topic = 'invalid';
  if (!data.message) errors.message = 'required';
  if (!config.meetingTypes.some((m) => m.id === data.meetingType)) errors.meetingType = 'invalid';
  if (!data.start || Number.isNaN(Date.parse(data.start))) errors.start = 'invalid';
  return { data, errors };
}

const officeAddress = () =>
  `${config.office.street}, ${config.office.city}, ${config.office.region} ${config.office.postalCode}`;

export function formatWhen(startISO, endISO) {
  const opts = { timeZone: config.timeZone };
  const day = new Intl.DateTimeFormat('en-US', { ...opts, weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }).format(new Date(startISO));
  const time = new Intl.DateTimeFormat('en-US', { ...opts, hour: 'numeric', minute: '2-digit' });
  return `${day}, ${time.format(new Date(startISO))} – ${time.format(new Date(endISO))} ${config.timeZoneLabel}`;
}

function describe(data, meeting, slot) {
  const where =
    data.meetingType === 'office' ? `${meeting.label} — ${config.office.name}, ${officeAddress()}`
      : data.meetingType === 'phone' ? `${meeting.label} — ${data.phone}`
        : meeting.label;
  return [
    `Consultation booked online at ${config.office.website.replace(/^https?:\/\//, '')}`,
    '',
    `When: ${formatWhen(slot.start, slot.end)}`,
    `Meeting: ${where}`,
    '',
    `Name: ${data.firstName} ${data.lastName}`,
    `Email: ${data.email}`,
    `Phone: ${data.phone || '—'}`,
    `How can we help?: ${data.topic || '—'}`,
    '',
    'Tell us briefly about your situation:',
    data.message,
    '',
    '—',
    `Questions or changes: ${config.office.phone} · ${config.office.email}`,
    'Contacting Cross + Compass, PLC through this website does not create an attorney-client relationship.',
  ].join('\n');
}

async function verifyTurnstile(token, env, request) {
  if (!env.TURNSTILE_SECRET_KEY) return true;
  if (!token) return false;
  const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
    method: 'POST',
    body: new URLSearchParams({
      secret: env.TURNSTILE_SECRET_KEY,
      response: token,
      remoteip: request.headers.get('cf-connecting-ip') || '',
    }),
  });
  const result = await res.json().catch(() => ({}));
  return Boolean(result.success);
}

async function notifyOffice(env, data, slot, description) {
  if (!env.RESEND_API_KEY || !env.NOTIFY_EMAIL) return;
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      from: env.NOTIFY_FROM || 'Cross + Compass Website <onboarding@resend.dev>',
      to: env.NOTIFY_EMAIL.split(',').map((s) => s.trim()).filter(Boolean),
      reply_to: data.email,
      subject: `New consultation: ${data.firstName} ${data.lastName} — ${formatWhen(slot.start, slot.end)}`,
      text: description,
    }),
  });
  if (!res.ok) throw new Error(`Resend failed (${res.status}): ${await res.text()}`);
}

// Best-effort flood protection (per server instance).
const recent = new Map();
function tooMany(request) {
  const ip = request.headers.get('cf-connecting-ip') || request.headers.get('x-forwarded-for') || 'local';
  const now = Date.now();
  const hits = (recent.get(ip) || []).filter((t) => now - t < 10 * 60_000);
  hits.push(now);
  recent.set(ip, hits);
  if (recent.size > 5000) recent.clear();
  return hits.length > 8;
}

export async function handleBook(request, env = {}) {
  const { provider, response } = providerOr503(env);
  if (response) return response;

  let body;
  try {
    const text = await request.text();
    if (text.length > 20_000) return json({ error: 'too_large' }, 413);
    body = JSON.parse(text);
  } catch {
    return json({ error: 'bad_request' }, 400);
  }
  if (!body || typeof body !== 'object') return json({ error: 'bad_request' }, 400);
  if (tooMany(request)) return json({ error: 'rate_limited' }, 429);
  if (body.website) return json({ error: 'rejected' }, 400); // honeypot field filled = bot

  const { data, errors } = validateBooking(body);
  if (Object.keys(errors).length) return json({ error: 'invalid', fields: errors }, 400);
  if (!(await verifyTurnstile(body.turnstileToken, env, request))) return json({ error: 'verification_failed' }, 400);

  try {
    // Re-check this exact time against the live calendar before booking.
    const now = new Date();
    const range = bookingRange(config, now);
    const t = Date.parse(data.start);
    const windowMin = new Date(Math.max(range.timeMin.getTime(), t - 86_400_000));
    const windowMax = new Date(Math.min(range.timeMax.getTime(), t + 86_400_000));
    if (windowMax <= windowMin) return json({ error: 'slot_unavailable' }, 409);
    const busy = await provider.getBusy(windowMin, windowMax, config);
    const slot = findSlot(computeAvailability(config, busy, now, range), data.start);
    if (!slot) return json({ error: 'slot_unavailable' }, 409);

    const meeting = config.meetingTypes.find((m) => m.id === data.meetingType);
    const location =
      data.meetingType === 'office' ? `${config.office.name}, ${officeAddress()}`
        : data.meetingType === 'phone' ? `Phone call: ${data.phone}`
          : '';
    const description = describe(data, meeting, slot);
    const created = await provider.createBooking(
      { ...data, start: slot.start, end: slot.end, location, description },
      config,
    );
    await notifyOffice(env, data, slot, description).catch((err) =>
      console.error('[scheduler] office notification failed:', err.message),
    );

    return json({
      ok: true,
      booking: {
        id: created.id,
        start: slot.start,
        end: slot.end,
        meetingType: data.meetingType,
        meetingLabel: meeting.label,
        location: data.meetingType === 'office' ? officeAddress() : location,
        videoLink: created.videoLink || null,
        email: data.email,
        invitationSent: Boolean(provider.sendsInvitations),
        demo: Boolean(provider.demo),
      },
    });
  } catch (err) {
    console.error('[scheduler] booking failed:', err.message);
    return json({ error: 'calendar_unavailable' }, 502);
  }
}

// ---------------------------------------------------------------------------
// Cross-origin access, for when the website is hosted separately from this API
// (e.g. site on GitHub Pages, API on a Cloudflare Worker). ALLOWED_ORIGINS is a
// comma-separated list, e.g. "https://adthocro123.github.io,https://www.crosscompasslaw.com".

function corsHeaders(request, env) {
  const origin = request.headers.get('origin');
  const allowed = String(env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (!origin || !allowed.includes(origin)) return null;
  return {
    'access-control-allow-origin': origin,
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'access-control-allow-headers': 'content-type',
    'access-control-max-age': '86400',
    vary: 'Origin',
  };
}

/** Single entry point: routes .../availability and .../book, with CORS. */
export async function handleApi(request, env = {}) {
  const url = new URL(request.url);
  const cors = corsHeaders(request, env);
  if (request.method === 'OPTIONS') return new Response(null, { status: cors ? 204 : 403, headers: cors || {} });
  let response;
  if (url.pathname.endsWith('/availability') && request.method === 'GET') response = await handleAvailability(request, env);
  else if (url.pathname.endsWith('/book') && request.method === 'POST') response = await handleBook(request, env);
  else response = json({ error: 'not_found' }, 404);
  if (!cors) return response;
  const headers = new Headers(response.headers);
  for (const [k, v] of Object.entries(cors)) headers.set(k, v);
  return new Response(response.body, { status: response.status, headers });
}
