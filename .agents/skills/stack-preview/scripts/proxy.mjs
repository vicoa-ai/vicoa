#!/usr/bin/env node
// One origin for the whole preview stack, so a single tunnel can serve it.
//
//   /ws          -> agent-facing server (realtime WebSocket)
//   /api/v1/...  -> user-facing backend REST API
//   /sign-in?key= -> signs in here, then the web's own /sign-in without the key
//   anything else -> web dashboard (pages, assets, Next route handlers, HMR)
//
// The web app has its own Next route handlers under /api/ (attachments,
// avatars, ...) but none under /api/v1/, so the split is unambiguous. Because
// the browser sees a single origin there is no CORS preflight, and an ngrok
// interstitial cookie covers the API calls too.
//
// Zero dependencies on purpose: it runs from the skill folder, outside any
// node_modules.
//
//   node proxy.mjs <listen-port> <web-port> <backend-port> <server-port>
//
// PREVIEW_SIGN_INS holds the accounts the sign-in links open, one
// "<key> <email> <password>" per line.

import http from 'node:http';
import net from 'node:net';

const [listenPort, webPort, backendPort, serverPort] = process.argv
  .slice(2)
  .map((value) => Number.parseInt(value, 10));

if (![listenPort, webPort, backendPort, serverPort].every(Number.isInteger)) {
  console.error('usage: proxy.mjs <listen-port> <web-port> <backend-port> <server-port>');
  process.exit(2);
}

const HOST = '127.0.0.1';

/** @param {string | undefined} url */
function route(url) {
  const path = (url ?? '/').split('?')[0];
  if (path === '/ws') return { name: 'server', port: serverPort };
  if (path === '/api/v1' || path.startsWith('/api/v1/')) {
    return { name: 'backend', port: backendPort };
  }
  return { name: 'web', port: webPort };
}

const signIns = new Map(
  (process.env.PREVIEW_SIGN_INS ?? '')
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [key, email, password] = line.split(' ');
      return [key, { email, password }];
    }),
);

async function sessionCookie({ email, password }, secure) {
  const response = await fetch(`http://${HOST}:${backendPort}/api/v1/auth/builtin/sign-in`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`the backend answered HTTP ${response.status}`);
  const session = await response.json();
  // Same cookie as setBuiltinSession in apps/web/lib/auth/builtin-client.ts;
  // `up` fails if the web stops reading it.
  return (
    `vicoa_session=${encodeURIComponent(session.access_token)}; Path=/; SameSite=Lax` +
    `; Expires=${new Date(session.expires_at).toUTCString()}${secure ? '; Secure' : ''}`
  );
}

// Redirects to the web's /sign-in, not the dashboard: it honours `redirect`, and
// shows the form when there is no session.
async function openSignInLink(req, res, url) {
  const account = signIns.get(url.searchParams.get('key'));
  url.searchParams.delete('key');
  const headers = {
    location: `/sign-in${url.search}`,
    'cache-control': 'no-store',
    'referrer-policy': 'no-referrer',
    'x-vicoa-preview': 'proxy',
  };
  if (account) {
    try {
      headers['set-cookie'] = await sessionCookie(account, req.headers['x-forwarded-proto'] === 'https');
    } catch (error) {
      console.error(`stack-preview: sign-in link for ${account.email}: ${error.message}`);
    }
  }
  res.writeHead(302, headers).end();
}

const proxy = http.createServer((req, res) => {
  if (req.method === 'GET' && req.url?.startsWith('/sign-in?')) {
    const url = new URL(req.url, `http://${HOST}`);
    if (url.searchParams.has('key')) {
      void openSignInLink(req, res, url);
      return;
    }
  }
  const target = route(req.url);
  const upstream = http.request(
    {
      host: HOST,
      port: target.port,
      method: req.method,
      path: req.url,
      // Host stays the public hostname: Next dev and the backend both see the
      // origin the browser used, exactly as with a direct tunnel.
      headers: req.headers,
    },
    (upstreamRes) => {
      res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.statusMessage, [
        ...upstreamRes.rawHeaders,
        'x-vicoa-preview',
        target.name,
      ]);
      upstreamRes.pipe(res);
    },
  );
  upstream.on('error', (error) => {
    if (res.headersSent) {
      res.destroy();
      return;
    }
    res.writeHead(502, { 'content-type': 'text/plain', 'x-vicoa-preview': target.name });
    res.end(`stack-preview: ${target.name} on 127.0.0.1:${target.port} is not answering (${error.message})\n`);
  });
  req.pipe(upstream);
});

// WebSocket (and Next's HMR socket): replay the request head to the upstream
// and splice the two sockets together.
proxy.on('upgrade', (req, socket, head) => {
  const target = route(req.url);
  const upstream = net.connect(target.port, HOST, () => {
    let raw = `${req.method} ${req.url} HTTP/${req.httpVersion}\r\n`;
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      raw += `${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}\r\n`;
    }
    upstream.write(`${raw}\r\n`);
    if (head.length > 0) upstream.write(head);
    socket.pipe(upstream).pipe(socket);
  });
  upstream.on('error', () => socket.destroy());
  socket.on('error', () => upstream.destroy());
});

// Long-lived responses (SSE, slow uploads) must not be cut by Node's defaults.
proxy.requestTimeout = 0;

proxy.listen(listenPort, HOST, () => {
  console.log(
    `stack-preview proxy on http://${HOST}:${listenPort} -> web :${webPort}, backend :${backendPort}, server :${serverPort}`,
  );
});
