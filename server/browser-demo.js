// Runs the scheduling API inside the browser with the demo calendar. Used for
// static previews (e.g. GitHub Pages) where no server is available, so people
// can click through the whole booking flow. Nothing is booked for real, and the
// page shows a "Preview · demo calendar" badge.
//
// Enabled by building with SCHEDULER_API=demo.

import { handleAvailability, handleBook } from './handlers.js';

const env = { CALENDAR_PROVIDER: 'demo' };

window.ccDemoApi = async (path, init = {}) => {
  const url = new URL(path, window.location.href);
  const request = new Request(url, init);
  if (url.pathname.endsWith('/availability')) return handleAvailability(request, env);
  if (url.pathname.endsWith('/book')) return handleBook(request, env);
  return new Response(JSON.stringify({ error: 'not_found' }), { status: 404, headers: { 'content-type': 'application/json' } });
};

window.dispatchEvent(new Event('cc-demo-ready'));
