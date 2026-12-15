// Zenith Host proxy: serves the site and forwards /ptero/* to your Pterodactyl panel (fixes CORS, hides API key).
// Run: PANEL_URL=https://panel.example.com PANEL_API_KEY=ptla_xxx PROXY_TOKEN=secret PORT=3000 node zenith-proxy.js
// Needs Node 18+. Put zenith_host_v6.html next to this file (renamed index.html is also fine).
const http = require('http'), fs = require('fs'), path = require('path');
const PANEL = (process.env.PANEL_URL || '').replace(/\/+$/, ''), KEY = process.env.PANEL_API_KEY || '', TOKEN = process.env.PROXY_TOKEN || '';
const PORT = process.env.PORT || 3000;
if (!PANEL) { console.error('Set PANEL_URL'); process.exit(1); }
http.createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, Accept, X-Proxy-Token');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,DELETE,OPTIONS');
  if (req.method === 'OPTIONS') return res.end();
  if (req.url.startsWith('/ptero/')) {
    if (TOKEN && req.headers['x-proxy-token'] !== TOKEN) { res.statusCode = 401; return res.end('{"errors":[{"detail":"Bad proxy token"}]}'); }
    const chunks = []; for await (const c of req) chunks.push(c);
    try {
      const r = await fetch(PANEL + req.url.slice(6), { method: req.method,
        headers: { Authorization: 'Bearer ' + (KEY || (req.headers.authorization || '').replace(/^Bearer /, '')), Accept: 'application/vnd.pterodactyl.v1+json', 'Content-Type': 'application/json' },
        body: ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(chunks) });
      res.statusCode = r.status; res.setHeader('Content-Type', 'application/json'); return res.end(await r.text());
    } catch (e) { res.statusCode = 502; return res.end(JSON.stringify({ errors: [{ detail: e.message }] })); }
  }
  const f = ['index.html', 'zenith_host_v6.html'].map(n => path.join(__dirname, n)).find(fs.existsSync);
  if (!f) { res.statusCode = 404; return res.end('html not found'); }
  res.setHeader('Content-Type', 'text/html; charset=utf-8'); fs.createReadStream(f).pipe(res);
}).listen(PORT, () => console.log('Zenith proxy on :' + PORT));
