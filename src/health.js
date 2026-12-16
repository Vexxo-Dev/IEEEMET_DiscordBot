import http from 'node:http';

/** Small HTTP health endpoint for the container or a reverse proxy. */
export function createHealthServer({ host = '127.0.0.1', port = 0, getState }) {
  let server = null;

  const send = (res, status, body) => {
    const text = JSON.stringify(body);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Length': Buffer.byteLength(text),
    });
    res.end(text);
  };

  const handle = (req, res) => {
    const pathname = String(req.url ?? '/').split('?')[0];
    if (req.method === 'GET' && pathname === '/healthz') {
      send(res, 200, { status: 'ok', time: new Date().toISOString() });
      return;
    }
    if (req.method === 'GET' && pathname === '/readyz') {
      const state = getState();
      send(res, state.ready ? 200 : 503, state.body);
      return;
    }
    if (pathname !== '/healthz' && pathname !== '/readyz') {
      send(res, 404, { error: 'not_found' });
      return;
    }
    send(res, 405, { error: 'method_not_allowed' });
  };

  return {
    async start() {
      if (server) return server.address();
      const current = http.createServer(handle);
      await new Promise((resolve, reject) => {
        current.once('error', reject);
        current.listen(port, host, () => {
          current.off('error', reject);
          resolve();
        });
      });
      server = current;
      return current.address();
    },
    async stop() {
      if (!server) return;
      const current = server;
      server = null;
      await new Promise((resolve) => current.close(() => resolve()));
    },
    address() {
      return server?.address() ?? null;
    },
  };
}
