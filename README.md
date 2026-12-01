# Cross + Compass, PLC — website + consultation scheduler

A rebuild of [crosscompasslaw.com](https://www.crosscompasslaw.com). **Every word of the original site is kept verbatim** (an automated check compared all 531 text blocks). The design is new, and so is the **Schedule a Consultation** system: visitors enter their details and see *all* open consultation times for the next four weeks on one board, in whichever order they prefer. Booking puts the appointment straight onto the firm's Google Calendar and emails the client a calendar invitation.

- Static pages (no framework) + a small serverless API for scheduling
- Zero npm dependencies. Needs Node 20+ (built with Node 24).
- **Live preview:** <https://adthocro123.github.io/crosscompass-law-site/> (GitHub Pages, demo calendar). See [GitHub Pages](#github-pages).
- For the real site: Cloudflare Pages (free), or GitHub Pages plus a free Cloudflare Worker for the scheduler.

---

## Quick start

```bash
npm run dev      # preview at http://localhost:8788 (scheduler uses a demo calendar)
npm test         # unit tests: availability math, booking API, Google connector
npm run build    # writes the deployable site to dist/
```

In the preview the scheduler shows a **"Preview · demo calendar"** badge and realistic sample availability. Nothing is booked for real.

---

## How the scheduler works

1. **Your information**: name, email, phone, "How can we help?", "Tell us briefly about your situation", and in person / phone / video. These are the same fields and wording as the old Squarespace form, plus phone and meeting type.
2. **Choose a time**: one board shows **every open start time for the next 4 weeks**: weeks side by side on desktop, stacked on phones, with past days, booked days and holidays hatched out. There's a one-click **Next available**, keyboard navigation with arrow keys, and a **"My time zone"** switch that appears automatically for out-of-state visitors (e.g. a Chicago cottage owner).
3. **Confirm**: review everything, edit any part, then confirm.

Visitors can do step 1 or step 2 first ("View availability first"); the steps reorder themselves.

**Behind the scenes**

- Open times = the weekly hours in `scheduling.config.js`, minus anything marked *busy* on Steve's Google Calendar (plus a 15-minute buffer), minus anything sooner than 24 hours from now. Only free/busy is read, never event details.
- On **Confirm**, the server re-checks that exact time against the live calendar. If someone else just took it, the visitor sees "That time was just taken" and picks another, and nothing they typed is lost.
- The booking is created on the calendar as **"Cross + Compass consultation — [Name]"**, with all their details in the event description. The client is added as a guest, so **Google emails them a normal invitation** that they can accept into any calendar app. Video meetings get a Google Meet link automatically.
- Spam protection: a hidden honeypot field and per-visitor rate limiting. Optional Cloudflare Turnstile is supported (see below).
- Progress is kept if the page is reloaded, and is cleared after booking.

### Changing hours, length, holidays

Everything lives in **`scheduling.config.js`**, with comments: consultation length (default 60 min), start-time spacing (30 min), buffer, minimum notice (24 h), weeks shown (4), weekly hours (Mon–Fri 9–12 and 1–5 by default), closed dates, and meeting types. Commit and redeploy after editing.

> **Please confirm these defaults with Steve.** They are sensible placeholders, not something the old site stated.

To block time without editing the config, put a "busy" event on the Google Calendar; it disappears from the board immediately. Events marked *Free* in Google Calendar do not block bookings.

---

## Connect Google Calendar (one time, ~10 minutes)

The firm's email runs on Google Workspace, so the scheduler connects to Steve's Google Calendar.

1. Go to <https://console.cloud.google.com> **signed in as steve@crosscompasslaw.com** and create a project (e.g. "Cross Compass Website").
2. **APIs & Services → Library** → enable **Google Calendar API**.
3. **Google Auth Platform → Branding / Audience** (older consoles call this the "OAuth consent screen"): app name "Cross + Compass Website", and **User type: Internal**. Internal means no Google review and the connection does not expire.
4. **Clients → Create client → Application type: Desktop app**. Copy the **Client ID** and **Client secret**.
5. In this folder: `cp .dev.vars.example .dev.vars`, then paste both values into `.dev.vars`.
6. Run `npm run google:auth`. A browser opens: sign in as steve@ and click **Allow**. The terminal prints a `GOOGLE_REFRESH_TOKEN=…` line. Paste it into `.dev.vars` and set `CALENDAR_PROVIDER=google`.
7. `npm run dev` now shows Steve's real availability. Note that **bookings made now are real**: make one test booking, then delete the event.

Permissions requested: *see free/busy* and *manage events*. Nothing else in the account is touched. Keep `.dev.vars` private (it is git-ignored).

Optional variables (all listed in `.dev.vars.example`):

| Variable | Purpose |
|---|---|
| `GOOGLE_CALENDAR_ID` | Calendar that receives bookings (default `primary`) |
| `GOOGLE_BUSY_CALENDAR_IDS` | Extra calendars whose busy times should also block availability (e.g. a personal calendar shared with steve@) |
| `TURNSTILE_SITE_KEY` / `TURNSTILE_SECRET_KEY` | Cloudflare Turnstile spam check on the Confirm step |
| `RESEND_API_KEY` / `NOTIFY_EMAIL` / `NOTIFY_FROM` | Also email the office a summary of each new booking (via resend.com) |
| `ALLOWED_ORIGINS` | Only for the standalone Worker: websites allowed to call the API |

---

## GitHub Pages

The repo publishes itself to **<https://adthocro123.github.io/crosscompass-law-site/>** through `.github/workflows/pages.yml`. Every push to `main` runs the tests, builds, and redeploys (about a minute). Watch progress under the repo's **Actions** tab.

This copy is a **preview**:

- It is marked `noindex`, so it won't compete in Google with the firm's real site.
- GitHub Pages can only serve files, not run server code. The scheduler therefore runs its **demo calendar inside the visitor's browser** (badge: "Preview · demo calendar"). Everything works end to end, but nothing is booked and no invitations go out.

### Taking real bookings while staying on GitHub Pages

The scheduling API runs as a free **Cloudflare Worker**, and the GitHub Pages site calls it.

1. Do "Connect Google Calendar" below to get the three `GOOGLE_*` values.
2. Deploy the API:
   ```bash
   cd workers/scheduler-api
   npx wrangler login
   npx wrangler deploy                          # prints https://crosscompass-scheduler-api.<you>.workers.dev
   npx wrangler secret put GOOGLE_CLIENT_ID      # repeat for GOOGLE_CLIENT_SECRET and GOOGLE_REFRESH_TOKEN
   ```
3. In GitHub: **Settings → Secrets and variables → Actions → Variables → New repository variable**: `SCHEDULER_API` = `https://crosscompass-scheduler-api.<you>.workers.dev/api`.
4. **Actions → Deploy to GitHub Pages → Run workflow.** The badge disappears and bookings land on the real calendar.

The Worker only accepts requests from the sites listed in `ALLOWED_ORIGINS` in `workers/scheduler-api/wrangler.toml`.

### Making GitHub Pages the real site

1. **Settings → Pages → Custom domain**: `www.crosscompasslaw.com`.
2. At Squarespace Domains, point the `www` CNAME to `adthocro123.github.io`. As always, leave the email (MX/TXT) records alone.
3. Add the repository variable `SITE_NOINDEX` = `0`, and do the Worker steps above.

GitHub Pages can't send the extra security headers or the `/home` → `/` redirects that Cloudflare Pages uses (`dist/_headers`, `dist/_redirects`). Both hosts work; Cloudflare Pages is the more complete option.

## Deploy (Cloudflare Pages)

**Option A: from GitHub (recommended).** Push this folder to a private repo. In Cloudflare: **Workers & Pages → Create → Pages → Connect to Git**, then:

- Build command: `npm run build`
- Build output directory: `dist`
- **Settings → Variables and Secrets** (Production): `CALENDAR_PROVIDER=google`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REFRESH_TOKEN` (mark the last two as secrets), optionally `GOOGLE_CALENDAR_ID`.

**Option B: direct upload.** Run from this folder so the `functions/` API is included:

```bash
npm run build
npx wrangler pages deploy dist --project-name crosscompass-law
```

The `functions/api/*` files become `/api/availability` and `/api/book` automatically. `dist/_headers` adds security headers (CSP, no framing, and so on) and long-lived caching. `dist/_redirects` sends old URLs like `/home` to the right place. Page URLs are unchanged from Squarespace (`/about`, `/estate-planning`, …), so existing Google rankings and links carry over.

Without `CALENDAR_PROVIDER` set, the scheduler doesn't show fake times. It tells visitors to call or email, and offers to pre-fill an email with their details.

### Pointing the domain at the new site

The domain's DNS is managed in **Squarespace Domains**.

1. In Cloudflare Pages: **Custom domains → add `www.crosscompasslaw.com`**. It shows a CNAME target like `crosscompass-law.pages.dev`.
2. In Squarespace Domains → DNS: change the **`www` CNAME** from `ext-sq.squarespace.com` to that target. Point the bare domain at `https://www.crosscompasslaw.com` using Squarespace's domain forwarding.
3. ⚠️ **Do not touch the MX, TXT or other records.** They run the firm's Google Workspace email and verifications.
4. Only after the new site is live and a real booking works, cancel the Squarespace *website* plan. Keep the domain registration.
5. In Google Search Console, submit `https://www.crosscompasslaw.com/sitemap.xml`.

---

## Editing content

| What | Where |
|---|---|
| Page text | `src/pages/*.html` (each page's title, description and call-to-action text are in the JSON block at the top) |
| Header, footer, nav | `src/partials/header.html`, `src/partials/footer.html` |
| Styles | `src/assets/css/site.css` (colors and type sizes are variables at the top) |
| Photos | `src/assets/img/` |
| Scheduler behaviour | `scheduling.config.js` (settings), `src/assets/js/scheduler.js` (screen), `server/` (API) |

`npm run dev` rebuilds on save. FAQ answers automatically become Google FAQ structured data.

Build options (environment variables): `BASE_PATH` (serve from a sub-path), `PUBLIC_URL`, `SITE_NOINDEX=1`, `SCHEDULER_API` (`/api`, a full URL, or `demo`), and `TARGET=github-pages`. They are documented at the top of `build.mjs`.

## Project layout

```
build.mjs               static site builder (pages + partials → dist/, sitemap, headers, redirects)
scheduling.config.js    office hours, consultation length, holidays, meeting types
server/availability.js  slot math (time zones/DST, buffers, notice) — pure functions
server/google.js        Google Calendar connector (free/busy + create event with invite)
server/demo.js          sample calendar for previews
server/handlers.js      /api/availability and /api/book (+ CORS router for a separate site)
server/browser-demo.js  runs the demo API in the browser (GitHub Pages preview)
functions/api/          Cloudflare Pages Function wrappers
workers/scheduler-api/  standalone Cloudflare Worker for the API (GitHub Pages + real bookings)
.github/workflows/      GitHub Pages build and deploy
scripts/dev.mjs         local preview server
scripts/google-auth.mjs one-time Google sign-in helper
src/                    pages, partials, CSS, JS, fonts, images
tests/                  node:test unit tests
```

---

## What changed from the Squarespace site

**Same words, new everything else**

- New visual design built from the existing brand: lake-navy, warm paper, brass, a redrawn compass logo (sharp at any size), EB Garamond to match the logo's typeface, larger and more readable body text, a lakeside cottage illustration, and a subtle lake-chart texture.
- Fully responsive with a proper mobile menu. Checked with axe-core against WCAG 2.1 AA, with keyboard and screen-reader support and respect for "reduce motion".
- Fast: no Squarespace scripts, self-hosted fonts (no Google Fonts tracking), responsive images.

**Fixed problems on the old site**

- Contact page social icons linked to **Squarespace's own LinkedIn and Twitter**. Google's structured data also listed those as the firm's profiles. Both removed.
- The site used Squarespace's **default favicon**. It now has a compass favicon, Apple touch icon and a 1200×630 share image.
- "Explore Cottage & Family Property Planning →" on the Real Estate page **linked to itself**. Cottage links now jump to the cottage sections.
- The "Let's Start a Conversation" heading was accidentally a phone link. The Resources page had no main (H1) heading.
- Structured data said "LocalBusiness" with **Saturday 8–6 hours** and no unit number. It's now a proper `LegalService` + attorney `Person` with the full address, FAQs and breadcrumbs.
- Added sitemap, robots.txt, canonical URLs, security headers, and redirects for `/home` and similar old paths.

## Before launch

- [ ] Confirm consultation hours, length (60 min), meeting types and holidays in `scheduling.config.js`
- [ ] Replace `src/assets/img/steven-cross.jpg` with a higher-resolution headshot (the only copy on Squarespace was 317×399 px)
- [ ] Connect Google Calendar and make one real test booking on production
- [ ] Consider a short privacy policy page: the scheduler collects names, emails and phone numbers. Not added because the brief was to keep the wording unchanged.
