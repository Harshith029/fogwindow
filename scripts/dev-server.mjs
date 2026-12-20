// Local dev server. Every request goes through the real Lambda handler, which serves web/
// directly (FOGWINDOW_PUBLIC_DIR), so local and AWS responses, headers included, match.
// Usage: node scripts/dev-server.mjs   (then open http://127.0.0.1:8787)
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const PORT = Number(process.env.PORT || 8787);
process.env.FOGWINDOW_PUBLIC_DIR ??= join(dirname(fileURLToPath(import.meta.url)), '..', 'web');
// Imported after the env var is set, because the handler reads it at load time.
const { handler } = await import('../backend/src/index.mjs');

createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://127.0.0.1');
    const result = await handler({
      rawPath: url.pathname,
      queryStringParameters: Object.fromEntries(url.searchParams),
    });
    res.writeHead(result.statusCode, result.headers);
    res.end(result.body);
  } catch (err) {
    process.stderr.write(`dev-server: ${err.stack || err}\n`);
    if (!res.headersSent) res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('Internal error');
  }
}).listen(PORT, '127.0.0.1', () => {
  process.stdout.write(`FogWindow dev server on http://127.0.0.1:${PORT}\n`);
});
