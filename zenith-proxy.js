// Zenith Host server: serves the site, shared database API (/api/*) and Pterodactyl proxy (/ptero/*).
// Node 18+, no dependencies.
// ENV: PANEL_URL, PANEL_API_KEY, PROXY_TOKEN  (Pterodactyl proxy)
//      SUPABASE_URL, SUPABASE_KEY             (optional but recommended: permanent database; use the service_role key)
// Without Supabase the data is kept in data.json, which Render wipes on every deploy/restart.
const http = require('http'), fs = require('fs'), path = require('path');
const PANEL = (process.env.PANEL_URL || '').replace(/\/+$/, ''), KEY = process.env.PANEL_API_KEY || '', TOKEN = process.env.PROXY_TOKEN || '';
const SB_URL = (process.env.SUPABASE_URL || '').replace(/\/+$/, ''), SB_KEY = process.env.SUPABASE_KEY || '';
const PORT = process.env.PORT || 3000, FILE = path.join(__dirname, 'data.json');
const DEFAULT_ADMINS = [{ email: 'prince@gmail.com', name: 'Prince', hash: 'f2f0e4f389575467d763679c2fea4a765e2d089134650f08495fb8bf10783d6b' }];
const PRIVATE = ['admins', 'ptero', 'adminPassword', 'adminPin', 'adminUsername', 'adminDisplayName'];

let db = { users: [], tickets: [], servers: [], plans: null, promos: null, settings: null };
const sbH = () => ({ apikey: SB_KEY, Authorization: 'Bearer ' + SB_KEY });
async function loadDb() {
  try {
    if (SB_URL) { const r = await fetch(SB_URL + '/rest/v1/kv?key=eq.db&select=value', { headers: sbH() }); const j = await r.json(); if (Array.isArray(j) && j[0]) db = { ...db, ...j[0].value }; else if (!Array.isArray(j)) console.error('Supabase load error', JSON.stringify(j)); }
    else if (fs.existsSync(FILE)) db = { ...db, ...JSON.parse(fs.readFileSync(FILE, 'utf8')) };
  } catch (e) { console.error('load failed:', e.message); }
}
let saveT = null;
function saveDb() {
  clearTimeout(saveT);
  saveT = setTimeout(async () => {
    try {
      if (SB_URL) { const r = await fetch(SB_URL + '/rest/v1/kv', { method: 'POST', headers: { ...sbH(), 'Content-Type': 'application/json', Prefer: 'resolution=merge-duplicates' }, body: JSON.stringify([{ key: 'db', value: db }]) }); if (!r.ok) console.error('Supabase save error', await r.text()); }
      else fs.writeFileSync(FILE, JSON.stringify(db));
    } catch (e) { console.error('save failed:', e.message); }
  }, 400);
}

const adminsList = () => (db.settings && Array.isArray(db.settings.admins) && db.settings.admins.length ? db.settings.admins : DEFAULT_ADMINS);
const findAdmin = (e, h) => adminsList().find(a => a.email === e && a.hash === h);
const findUser = (e, h) => db.users.find(u => String(u.email).toLowerCase() === e && u.passHash && u.passHash === h);
const emailTaken = e => db.users.some(u => String(u.email).toLowerCase() === e) || adminsList().some(a => a.email === e);
const pubSettings = () => { const s = { ...(db.settings || {}) }; PRIVATE.forEach(k => delete s[k]); return s; };
const arr = x => Array.isArray(x) ? x : [];
const own = (list, u) => list.filter(x => x.userId === u.id);

function mergeList(srv, pay, known, key, both) {
  const sm = new Map(srv.map(x => [key(x), x])), pk = new Set(pay.map(key)), kn = new Set(known || []), out = [];
  for (const x of pay) { const s = sm.get(key(x)); out.push(s && both ? both(s, x) : x); }
  for (const s of srv) if (!pk.has(key(s)) && !kn.has(key(s))) out.push(s);
  return out;
}
const mkey = m => JSON.stringify([m.sender, m.text, m.time]);
function mergeTicket(s, p, statusFromServer) {
  const seen = new Set(arr(p.messages).map(mkey));
  const extra = arr(s.messages).filter(m => !seen.has(mkey(m)));
  const t = { ...p, messages: [...arr(p.messages), ...extra] };
  if (statusFromServer) t.status = s.status;
  return t;
}

const hits = new Map();
function limited(ip) { const now = Date.now(), a = (hits.get(ip) || []).filter(t => now - t < 300000); a.push(now); hits.set(ip, a); return a.length > 40; }

const routes = {
  'GET /api/bootstrap': () => [200, { plans: db.plans, promos: db.promos, settings: pubSettings() }],
  'POST /api/check': b => [200, { taken: emailTaken(String(b.email || '').toLowerCase()) }],
  'POST /api/register': b => {
    const u = b.user || {}, email = String(u.email || '').toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !u.username || !u.passHash) return [400, { error: 'invalid' }];
    if (emailTaken(email)) return [409, { error: 'exists' }];
    let id = String(u.id || ''); while (!id || db.users.some(x => x.id === id)) id = 'ZH-' + Math.floor(1000 + Math.random() * 9000);
    const user = { id, username: String(u.username).slice(0, 40), email, discord: String(u.discord || '-').slice(0, 60), passHash: String(u.passHash), joinedAt: u.joinedAt || new Date().toISOString().split('T')[0] };
    db.users.push(user); saveDb(); return [200, { ok: true, user }];
  },
  'POST /api/login': b => {
    const e = String(b.email || '').toLowerCase(), h = String(b.hash || '');
    if (findAdmin(e, h)) return [200, { role: 'admin', state: { users: db.users, tickets: db.tickets, servers: db.servers, plans: db.plans, promos: db.promos, settings: db.settings } }];
    const u = findUser(e, h);
    if (u) return [200, { role: 'customer', user: u, tickets: own(db.tickets, u), servers: own(db.servers, u) }];
    const known = emailTaken(e);
    return [401, { reason: known ? 'badpass' : 'nouser' }];
  },
  'POST /api/sync': b => {
    const e = String(b.email || '').toLowerCase(), h = String(b.hash || ''), d = b.data || {}, kn = b.known || {};
    if (findAdmin(e, h)) {
      db.users = mergeList(db.users, arr(d.users), kn.users, u => String(u.email).toLowerCase());
      db.tickets = mergeList(db.tickets, arr(d.tickets), kn.tickets, t => t.id, (s, p) => mergeTicket(s, p, false));
      db.servers = mergeList(db.servers, arr(d.servers), kn.servers, s => s.id);
      if (Array.isArray(d.plans) && d.plans.length) db.plans = d.plans;
      if (Array.isArray(d.promos)) db.promos = d.promos;
      if (d.settings && typeof d.settings === 'object') { const keep = adminsList(); db.settings = { ...d.settings }; if (!Array.isArray(db.settings.admins) || !db.settings.admins.length) db.settings.admins = keep; }
      saveDb();
      return [200, { role: 'admin', users: db.users, tickets: db.tickets, servers: db.servers, plans: db.plans, promos: db.promos, settings: db.settings }];
    }
    const u = findUser(e, h); if (!u) return [401, { error: 'auth' }];
    const mine = arr(d.tickets).filter(t => t.userId === u.id);
    const merged = mergeList(own(db.tickets, u), mine, kn.tickets, t => t.id, (s, p) => mergeTicket(s, p, true));
    db.tickets = db.tickets.filter(t => t.userId !== u.id).concat(merged);
    arr(d.servers).filter(s => s.userId === u.id).forEach(ps => { const s = db.servers.find(x => x.id === ps.id && x.userId === u.id); if (s && ps.powerState) s.powerState = ps.powerState; });
    saveDb();
    return [200, { role: 'customer', user: u, tickets: own(db.tickets, u), servers: own(db.servers, u) }];
  }
};

const server = http.createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, Accept, X-Proxy-Token');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,DELETE,OPTIONS');
  if (req.method === 'OPTIONS') return res.end();
  const url = req.url.split('?')[0];
  const chunks = []; let size = 0;
  for await (const c of req) { size += c.length; if (size > 8e6) { res.statusCode = 413; return res.end('too large'); } chunks.push(c); }
  const raw = Buffer.concat(chunks);

  if (url.startsWith('/api/')) {
    const fn = routes[req.method + ' ' + url];
    res.setHeader('Content-Type', 'application/json');
    if (!fn) { res.statusCode = 404; return res.end('{"error":"not found"}'); }
    const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
    if (url === '/api/login' && limited(ip)) { res.statusCode = 429; return res.end('{"error":"too many attempts"}'); }
    let body = {}; try { body = raw.length ? JSON.parse(raw) : {}; } catch (e) { res.statusCode = 400; return res.end('{"error":"bad json"}'); }
    try { const [code, out] = fn(body); res.statusCode = code; return res.end(JSON.stringify(out)); }
    catch (e) { console.error(e); res.statusCode = 500; return res.end('{"error":"server"}'); }
  }
  if (url.startsWith('/ptero/')) {
    if (!PANEL) { res.statusCode = 503; return res.end('{"errors":[{"detail":"PANEL_URL not set"}]}'); }
    if (TOKEN && req.headers['x-proxy-token'] !== TOKEN) { res.statusCode = 401; return res.end('{"errors":[{"detail":"Bad proxy token"}]}'); }
    try {
      const r = await fetch(PANEL + req.url.slice(6), { method: req.method,
        headers: { Authorization: 'Bearer ' + (KEY || (req.headers.authorization || '').replace(/^Bearer /, '')), Accept: 'application/vnd.pterodactyl.v1+json', 'Content-Type': 'application/json' },
        body: ['GET', 'HEAD'].includes(req.method) ? undefined : raw });
      res.statusCode = r.status; res.setHeader('Content-Type', 'application/json'); return res.end(await r.text());
    } catch (e) { res.statusCode = 502; return res.end(JSON.stringify({ errors: [{ detail: e.message }] })); }
  }
  const f = ['index.html', 'zenith_host_v6.html'].map(n => path.join(__dirname, n)).find(fs.existsSync);
  if (!f) { res.statusCode = 404; return res.end('html not found'); }
  res.setHeader('Content-Type', 'text/html; charset=utf-8'); fs.createReadStream(f).pipe(res);
});
loadDb().then(() => server.listen(PORT, () => console.log('Zenith server on :' + PORT + (SB_URL ? ' (Supabase DB)' : ' (local file DB)'))));
