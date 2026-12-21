/**
 * AWS Lambda entry point behind an API Gateway HTTP API (payload v2).
 *   GET /api/plan    fog plan for a trip (JSON)
 *   GET /api/health  liveness check
 *   GET /*           the web app (static files bundled in ../public)
 */
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { budgetFromContext } from './budget.mjs';
import { UserError } from './errors.mjs';
import { planTrip } from './plan.mjs';
import { UpstreamError } from './sources.mjs';

// The local dev server points this at web/ so local and AWS responses, headers included, match.
const PUBLIC_DIR = process.env.FOGWINDOW_PUBLIC_DIR || join(dirname(fileURLToPath(import.meta.url)), '..', 'public');
// Flat names only: no slashes or dots before the extension, so nothing outside PUBLIC_DIR is reachable.
const STATIC_NAME = /^[a-z0-9_-]+\.(html|js|css|svg|txt)$/i;
const CONTENT_TYPES = Object.freeze({
  html: 'text/html; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  svg: 'image/svg+xml',
  txt: 'text/plain; charset=utf-8',
});
const SECURITY_HEADERS = Object.freeze({
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'strict-transport-security': 'max-age=31536000; includeSubDomains',
  'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=()',
});
// The page loads Leaflet from unpkg (with SRI), fonts from Google Fonts and map tiles from
// OpenStreetMap. It has no inline scripts or styles, so none are allowed.
const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self' https://unpkg.com",
  "style-src 'self' https://unpkg.com https://fonts.googleapis.com",
  'font-src https://fonts.gstatic.com',
  "img-src 'self' data: https://unpkg.com https://tile.openstreetmap.org",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "object-src 'none'",
].join('; ');

function json(statusCode, body, cacheSeconds = 0) {
  return {
    statusCode,
    headers: {
      ...SECURITY_HEADERS,
      'content-type': 'application/json; charset=utf-8',
      'cache-control': cacheSeconds ? `public, max-age=${cacheSeconds}` : 'no-store',
    },
    body: JSON.stringify(body),
  };
}

async function serveStatic(path) {
  const name = path === '/' ? 'index.html' : path.slice(1);
  if (!STATIC_NAME.test(name)) return json(404, { ok: false, error: 'Not found' });
  try {
    const body = await readFile(join(PUBLIC_DIR, name), 'utf8');
    const ext = name.split('.').pop().toLowerCase();
    const isPage = ext === 'html';
    return {
      statusCode: 200,
      headers: {
        ...SECURITY_HEADERS,
        ...(isPage ? { 'content-security-policy': CONTENT_SECURITY_POLICY } : {}),
        'content-type': CONTENT_TYPES[ext],
        'cache-control': isPage ? 'no-cache' : 'public, max-age=300',
      },
      body,
    };
  } catch {
    return json(404, { ok: false, error: 'Not found' });
  }
}

const UPSTREAM_MESSAGE = 'The weather or road service did not answer in time. Please try again in a minute.';

/** Lambda handler. context (optional locally) sets the time budget for upstream calls. */
export async function handler(event, context) {
  const path = event?.rawPath || '/';
  const started = Date.now();
  try {
    if (path === '/api/health') return json(200, { ok: true, data: { status: 'ok' } });
    if (path === '/api/plan') {
      const budget = budgetFromContext(context);
      const data = await planTrip(event.queryStringParameters || {}, undefined, { budget });
      const response = json(200, { ok: true, data }, 120);
      console.log(JSON.stringify({
        msg: 'plan',
        mode: data.mode,
        km: data.route.distanceKm,
        candidates: data.candidates.length,
        incomplete: data.incomplete.length,
        checked: Object.keys(data.stability).length,
        deadline: data.deadline !== null,
        cache: data.cache,
        bytes: Buffer.byteLength(response.body),
        ms: Date.now() - started,
      }));
      return response;
    }
    return await serveStatic(path);
  } catch (err) {
    if (err instanceof UserError) return json(400, { ok: false, error: err.message });
    console.error(JSON.stringify({ msg: 'request_failed', path, error: err.message, stack: err.stack }));
    if (err instanceof UpstreamError) {
      return json(err.status, { ok: false, error: err.userMessage ?? UPSTREAM_MESSAGE });
    }
    return json(500, { ok: false, error: 'Something went wrong on our side. Please try again.' });
  }
}
