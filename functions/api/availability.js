// Cloudflare Pages Function: GET /api/availability
import { handleAvailability } from '../../server/handlers.js';

export const onRequestGet = ({ request, env }) => handleAvailability(request, env);
