// Cloudflare Pages Function: POST /api/book
import { handleBook } from '../../server/handlers.js';

export const onRequestPost = ({ request, env }) => handleBook(request, env);
