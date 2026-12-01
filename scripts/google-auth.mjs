// One-time setup: connect the scheduler to the firm's Google Calendar.
//
//   1. Put GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in .dev.vars (see README).
//   2. Run `npm run google:auth`, sign in as steve@crosscompasslaw.com, click Allow.
//   3. Copy the printed GOOGLE_REFRESH_TOKEN into .dev.vars and Cloudflare.
//
// Permissions requested: see free/busy times, and create/edit calendar events.
// It cannot read the contents of existing events or anything outside Calendar.

import { createServer } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { exec } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GOOGLE_SCOPES } from '../server/google.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const vars = {};
const file = path.join(ROOT, '.dev.vars');
if (existsSync(file)) {
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !line.trim().startsWith('#')) vars[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}
const clientId = process.env.GOOGLE_CLIENT_ID || vars.GOOGLE_CLIENT_ID;
const clientSecret = process.env.GOOGLE_CLIENT_SECRET || vars.GOOGLE_CLIENT_SECRET;
if (!clientId || !clientSecret) {
  console.error('\nMissing GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET.');
  console.error('Create an OAuth client (type: Desktop app) in Google Cloud, put both values in .dev.vars, then run this again.');
  console.error('Step-by-step instructions: README.md → "Connect Google Calendar".\n');
  process.exit(1);
}

const state = randomBytes(16).toString('hex');
const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  if (url.pathname !== '/oauth2callback') { res.writeHead(404); res.end(); return; }
  const done = (status, message) => {
    res.writeHead(status, { 'content-type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><body style="font:18px/1.5 system-ui;padding:48px;max-width:640px">${message}</body>`);
  };
  if (url.searchParams.get('state') !== state) return done(400, 'This sign-in link has expired. Run the command again.');
  if (url.searchParams.get('error')) {
    done(400, `Google returned: ${url.searchParams.get('error')}. You can close this tab.`);
    console.error(`\nSign-in was cancelled or refused (${url.searchParams.get('error')}).\n`);
    server.close();
    return;
  }
  try {
    const port = server.address().port;
    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code: url.searchParams.get('code'),
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: `http://127.0.0.1:${port}/oauth2callback`,
        grant_type: 'authorization_code',
      }),
    });
    const tokens = await tokenRes.json();
    if (!tokenRes.ok || !tokens.refresh_token) throw new Error(JSON.stringify(tokens));

    // Prove it works: ask for tomorrow's free/busy on the primary calendar.
    const now = new Date();
    const check = await fetch('https://www.googleapis.com/calendar/v3/freeBusy', {
      method: 'POST',
      headers: { authorization: `Bearer ${tokens.access_token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ timeMin: now.toISOString(), timeMax: new Date(now.getTime() + 86_400_000).toISOString(), items: [{ id: 'primary' }] }),
    });
    const ok = check.ok;

    done(200, `<h2>All set.</h2><p>The scheduler is connected${ok ? ' and can read your calendar' : ''}. You can close this tab and return to the terminal.</p>`);
    console.log('\n✅ Connected to Google Calendar' + (ok ? ' (free/busy check passed).' : ' (warning: the free/busy check failed — see README troubleshooting).'));
    console.log('\nAdd this line to .dev.vars and as an encrypted variable in Cloudflare Pages:\n');
    console.log(`GOOGLE_REFRESH_TOKEN=${tokens.refresh_token}\n`);
    console.log('Keep it private: anyone with it (plus the client secret) can add events to this calendar.\n');
  } catch (err) {
    done(500, 'Something went wrong exchanging the code. Check the terminal.');
    console.error('\nToken exchange failed:', err.message, '\n');
  } finally {
    server.close();
  }
});

server.listen(0, '127.0.0.1', () => {
  const port = server.address().port;
  const auth = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  auth.search = new URLSearchParams({
    client_id: clientId,
    redirect_uri: `http://127.0.0.1:${port}/oauth2callback`,
    response_type: 'code',
    scope: GOOGLE_SCOPES.join(' '),
    access_type: 'offline',
    prompt: 'consent',
    state,
  }).toString();
  console.log('\nOpening Google sign-in. Sign in as the account whose calendar should take bookings.');
  console.log('If the browser does not open, paste this link into it:\n');
  console.log(auth.toString() + '\n');
  const opener = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'start ""' : 'xdg-open';
  exec(`${opener} "${auth.toString()}"`, () => {});
});
