// Standalone scheduling API (a Cloudflare Worker) for when the website itself is
// hosted somewhere without serverless functions, such as GitHub Pages.
// Setup: README → "GitHub Pages" → "Taking real bookings".
import { handleApi } from '../../server/handlers.js';

export default {
  fetch: (request, env) => handleApi(request, env),
};
