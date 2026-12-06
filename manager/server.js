'use strict';
// VibeSkua Manager: a web page to watch and control one VibeSkua instance
// from another machine, as Skua Manager does on Windows.
//
// It talks to VibeSkua's tab host API (Skua.App.Avalonia/TabHostWindow.Api.cs)
// server-side, with the API token, so neither the token nor the API is ever
// exposed to the browser. The browser gets this server's own login.
//
// No dependencies: Node's own http, crypto and fetch (Node 22+).
//
// Environment:
//   MANAGER_PASSWORD       required: the login password
//   MANAGER_USER           login name (admin)
//   VIBESKUA_URL           the tab host API (http://127.0.0.1:8789)
//   VIBESKUA_TOKEN         its SKUA_API_TOKEN, if set there
//   PORT                   where this listens (3040)
//   MANAGER_ALLOW          who may connect: "lan" (private addresses, the
//                          default), "any", or a comma list of addresses and
//                          IPv4/IPv6 ranges ("lan" may be one of them)
//   MANAGER_TRUST_PROXY    1: behind a reverse proxy; take the client address
//                          and https from X-Forwarded-For / -Proto
//   MANAGER_SECURE_COOKIE  1: mark the session cookie Secure (served over https)
//   MANAGER_SESSION_HOURS  how long a login lasts (12)

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const net = require('net');

const env = name => (process.env[name] || '').trim().replace(/^["']|["']$/g, '').trim();
const on = name => /^(1|true|yes|on)$/i.test(env(name));

const PORT = Number(env('PORT')) || 3040;
const TARGET = (env('VIBESKUA_URL') || 'http://127.0.0.1:8789').replace(/\/+$/, '');
const TOKEN = env('VIBESKUA_TOKEN');
const USER = env('MANAGER_USER') || 'admin';
// Unquoted like every other setting: in compose's list form,
// `- MANAGER_PASSWORD="secret"` passes the quotes through, and nobody types
// them at the login. (A password meant to start and end with the same quote
// mark would lose them; use an .env file or the map form for that.)
const PASSWORD = env('MANAGER_PASSWORD');
const SESSION_MS = (Number(env('MANAGER_SESSION_HOURS')) || 12) * 3600_000;
const TRUST_PROXY = on('MANAGER_TRUST_PROXY');
const SECURE_COOKIE = on('MANAGER_SECURE_COOKIE');
const PUBLIC = path.join(__dirname, 'public');
const COOKIE = 'vsm_session';
const MAX_BODY = 1 << 20;

if (!PASSWORD) {
  console.error('[manager] MANAGER_PASSWORD is not set; refusing to start without a login.');
  process.exit(1);
}
if (PASSWORD.length < 10) console.warn('[manager] MANAGER_PASSWORD is short; use 10 characters or more.');

// ---- who may connect --------------------------------------------------------

function allowList(spec) {
  if (spec.toLowerCase() === 'any') return null;
  const list = new net.BlockList();
  for (const raw of spec.split(',').map(s => s.trim()).filter(Boolean)) {
    if (raw.toLowerCase() === 'lan') {
      // Private, loopback and link-local ranges, and 100.64/10 (Tailscale
      // and other carrier-grade NAT overlays).
      for (const [a, p] of [['10.0.0.0', 8], ['172.16.0.0', 12], ['192.168.0.0', 16], ['127.0.0.0', 8],
        ['169.254.0.0', 16], ['100.64.0.0', 10]]) list.addSubnet(a, p, 'ipv4');
      for (const [a, p] of [['fc00::', 7], ['fe80::', 10]]) list.addSubnet(a, p, 'ipv6');
      list.addAddress('::1', 'ipv6');
      continue;
    }
    const [addr, prefix] = raw.split('/');
    const type = net.isIPv6(addr) ? 'ipv6' : 'ipv4';
    if (!net.isIP(addr)) { console.error(`[manager] MANAGER_ALLOW: ignoring "${raw}"`); continue; }
    if (prefix === undefined) list.addAddress(addr, type);
    else list.addSubnet(addr, Number(prefix), type);
  }
  return list;
}
const ALLOW = allowList(env('MANAGER_ALLOW') || 'lan');

function clientIp(req) {
  let ip = req.socket.remoteAddress || '';
  if (TRUST_PROXY && req.headers['x-forwarded-for']) ip = String(req.headers['x-forwarded-for']).split(',')[0].trim();
  return ip.replace(/^::ffff:/, '');
}

function allowed(ip) {
  if (!ALLOW) return true;
  try { return ALLOW.check(ip, net.isIPv6(ip) ? 'ipv6' : 'ipv4'); } catch { return false; }
}

// ---- login and sessions -----------------------------------------------------

const sessions = new Map();   // id -> { user, expires }
const failures = new Map();   // ip -> { count, first, lockedUntil }
const FAIL_LIMIT = 5, FAIL_WINDOW = 15 * 60_000;

setInterval(() => {
  const now = Date.now();
  for (const [id, s] of sessions) if (s.expires < now) sessions.delete(id);
  for (const [ip, f] of failures) if (f.first + FAIL_WINDOW < now && f.lockedUntil < now) failures.delete(ip);
}, 60_000).unref();

const digest = s => crypto.createHash('sha256').update(String(s)).digest();
const same = (a, b) => crypto.timingSafeEqual(digest(a), digest(b));

function cookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

function session(req) {
  const id = cookies(req)[COOKIE];
  const s = id && sessions.get(id);
  if (!s || s.expires < Date.now()) return null;
  return s;
}

function secure(req) {
  return SECURE_COOKIE || (TRUST_PROXY && req.headers['x-forwarded-proto'] === 'https');
}

function setCookie(req, res, value, maxAgeMs) {
  res.setHeader('Set-Cookie', `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${Math.floor(maxAgeMs / 1000)}${secure(req) ? '; Secure' : ''}`);
}

async function login(req, res, ip) {
  const f = failures.get(ip);
  if (f && f.lockedUntil > Date.now()) {
    return send(res, 429, { error: `Too many failed logins. Try again in ${Math.ceil((f.lockedUntil - Date.now()) / 60000)} min.` });
  }
  let body;
  try { body = JSON.parse((await readBody(req)).toString('utf8') || '{}'); } catch { return send(res, 400, { error: 'bad request' }); }
  // Both compared every time, so the timing says nothing about which was wrong.
  const userOk = same(body.user || '', USER);
  const passwordOk = same(body.password || '', PASSWORD);
  if (!(userOk && passwordOk)) {
    const now = Date.now();
    const entry = f && f.first + FAIL_WINDOW > now ? f : { count: 0, first: now, lockedUntil: 0 };
    entry.count++;
    if (entry.count >= FAIL_LIMIT) entry.lockedUntil = now + FAIL_WINDOW;
    failures.set(ip, entry);
    console.warn(`[manager] failed login from ${ip} (${entry.count})`);
    await new Promise(r => setTimeout(r, 600));
    return send(res, 401, { error: 'Wrong user name or password.' });
  }
  failures.delete(ip);
  const id = crypto.randomBytes(32).toString('base64url');
  sessions.set(id, { user: USER, expires: Date.now() + SESSION_MS });
  setCookie(req, res, id, SESSION_MS);
  console.log(`[manager] ${USER} logged in from ${ip}`);
  send(res, 200, { user: USER });
}

function logout(req, res) {
  const id = cookies(req)[COOKIE];
  if (id) sessions.delete(id);
  setCookie(req, res, '', 0);
  send(res, 200, { ok: true });
}

// ---- the VibeSkua API, relayed ----------------------------------------------

async function relay(req, res, apiPath, query, s, ip) {
  const method = req.method;
  const body = method === 'GET' || method === 'HEAD' ? undefined : await readBody(req);
  const headers = { 'Content-Type': req.headers['content-type'] || 'application/json' };
  if (TOKEN) headers.Authorization = `Bearer ${TOKEN}`;
  // What was done, by whom; never the body (account passwords travel in it).
  if (method !== 'GET') console.log(`[manager] ${s.user}@${ip}: ${method} ${apiPath}${query}`);
  try {
    const reply = await fetch(TARGET + apiPath + query, {
      method, headers,
      // Even when empty: the tab host refuses a POST without a length (411).
      body,
      signal: AbortSignal.timeout(120_000),
    });
    const text = await reply.text();
    // Not this page's login: the browser must not take it for one.
    if (reply.status === 401) {
      return send(res, 502, { error: 'VibeSkua refused the API token: check VIBESKUA_TOKEN against its SKUA_API_TOKEN' });
    }
    res.writeHead(reply.status, { 'Content-Type': reply.headers.get('content-type') || 'application/json', 'Cache-Control': 'no-store' });
    res.end(text);
  } catch (e) {
    send(res, 502, { error: `VibeSkua did not answer (${TARGET}): ${e.cause?.code || e.message}` });
  }
}

// ---- Skua options for a new account ----------------------------------------
// The Add account dialog's Skua options: turned on once, when the new tab
// first logs in. Done here rather than in the page, so closing the page while
// the tab starts does not lose them. One job per tab; a newer one replaces it.

const INITIAL_OPTIONS = new Set(['LagKiller', 'HidePlayers', 'DisableFX', 'SkipCutscenes', 'InfiniteRange',
  'Magnetise', 'HeadlessMode', 'UseFunctionBasedSkills', 'StreamerMode']);
const INITIAL_WAIT_MS = 15 * 60_000;
const initialJobs = new Map();   // tab -> job id

async function vibeskua(method, apiPath) {
  const headers = { 'Content-Type': 'application/json' };
  if (TOKEN) headers.Authorization = `Bearer ${TOKEN}`;
  const reply = await fetch(TARGET + apiPath, {
    method, headers,
    body: method === 'GET' ? undefined : Buffer.alloc(0),   // a POST needs a length (411)
    signal: AbortSignal.timeout(30_000),
  });
  if (!reply.ok) throw new Error(`${reply.status} ${reply.statusText}`);
  return reply.json().catch(() => null);
}

async function initialOptions(req, res, s, ip) {
  let body;
  try { body = JSON.parse((await readBody(req)).toString('utf8') || '{}'); } catch { return send(res, 400, { error: 'bad request' }); }
  const tab = Number(body.tab);
  const options = Array.isArray(body.options) ? [...new Set(body.options.map(String))] : [];
  if (!Number.isInteger(tab) || tab < 1 || tab > 50) return send(res, 400, { error: 'tab must be 1-50' });
  const unknown = options.filter(o => !INITIAL_OPTIONS.has(o));
  if (unknown.length || !options.length) return send(res, 400, { error: unknown.length ? `unknown option: ${unknown.join(', ')}` : 'no options' });
  const id = crypto.randomUUID();
  initialJobs.set(tab, id);
  console.log(`[manager] ${s.user}@${ip}: tab ${tab}: ${options.join(', ')} on once it logs in`);
  runInitialOptions(tab, options, id);
  send(res, 200, { ok: true });
}

async function runInitialOptions(tab, options, id) {
  const deadline = Date.now() + INITIAL_WAIT_MS;
  const loggedIn = async () => {
    try { return !!(await vibeskua('GET', `/tabs/${tab}/api/status`))?.game?.loggedIn; } catch { return false; }   // not up yet
  };
  // An open tab given a new account restarts and logs in again: not the
  // session it may still show now.
  let waitForLogout = await loggedIn();
  while (Date.now() < deadline) {
    await new Promise(r => setTimeout(r, 5000));
    if (initialJobs.get(tab) !== id) return;   // replaced by a newer job
    const now = await loggedIn();
    if (waitForLogout) { if (!now) waitForLogout = false; continue; }
    if (!now) continue;
    const failed = [];
    for (const name of options) {
      try {
        const r = await vibeskua('POST', `/tabs/${tab}/api/army/option?name=${encodeURIComponent(name)}&value=true`);
        if (r?.error) failed.push(`${name} (${r.error})`);
      } catch (e) { failed.push(`${name} (${e.message})`); }
    }
    initialJobs.delete(tab);
    console.log(`[manager] tab ${tab} logged in: turned on ${options.join(', ')}${failed.length ? `; failed: ${failed.join(', ')}` : ''}`);
    return;
  }
  if (initialJobs.get(tab) === id) {
    initialJobs.delete(tab);
    console.warn(`[manager] tab ${tab} did not log in within ${INITIAL_WAIT_MS / 60000} min; its Skua options were not set (${options.join(', ')})`);
  }
}

// ---- serving ----------------------------------------------------------------

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.wasm': 'application/wasm' };

// Ruffle (the Preview) puts two <style> elements in its shadow DOM: its
// stylesheet and an empty one it fills through CSSOM. Allowed by hash, so the
// page's own styles stay 'self' only; the first hash is Ruffle 0.7.1's
// (RUFFLE_VERSION in the Dockerfile): a new version needs its hash here, which
// Chrome's console prints when it refuses the style.
const RUFFLE_STYLES = "'sha256-ZkgLurYRxhAKQETPII5RdGEXa9N3yPUbF48odoi9Cns=' 'sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU='";

const SECURITY_HEADERS = {
  'Content-Security-Policy': `default-src 'self'; img-src 'self' data:; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' ${RUFFLE_STYLES}; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`,
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
};

function send(res, status, obj) {
  if (res.headersSent) return res.end();
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', c => {
      size += c.length;
      if (size > MAX_BODY) { reject(new Error('body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function serveFile(res, rel) {
  const file = path.join(PUBLIC, rel);
  if (!file.startsWith(PUBLIC + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    res.writeHead(404); res.end(); return;
  }
  // Ruffle (public/ruffle, fixed per image) is 14 MB of WebAssembly: cached a
  // day rather than asked again on each Preview.
  const cache = rel.startsWith('ruffle/') ? 'private, max-age=86400' : 'no-cache';
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': cache, 'Content-Length': fs.statSync(file).size });
  fs.createReadStream(file).pipe(res);
}

// ---- game art for the Preview -------------------------------------------------
//
// The Preview draws a character with AQW's own viewer (characterB.swf, as
// account.aq.com's character page does) in Ruffle on this page. The viewer
// asks for its art at http://<page host>/game/gamefiles/... (it builds that
// from its own URL), so this server fetches those SWFs from game.aq.com and
// the page's CSP stays 'self'. SWF files only, for a logged-in session, kept
// in memory (up to GAME_CACHE_MB, least recently used out first) so trying
// items on does not ask the game's server again.
const GAME_ORIGIN = 'https://game.aq.com';
const GAME_PATH = /^\/game\/gamefiles\/[A-Za-z0-9_\-./ ()']+\.swf$/i;
const GAME_CACHE_MAX = (Number(env('GAME_CACHE_MB')) || 64) * 1024 * 1024;
const gameCache = new Map();   // path -> Buffer, least recently used first
let gameCacheSize = 0;
const gameFetches = new Map(); // path -> the fetch in flight

function fetchGameFile(p) {
  return new Promise((resolve, reject) => {
    const req = https.get(GAME_ORIGIN + encodeURI(p), { headers: { 'User-Agent': 'VibeSkua-Manager' }, timeout: 20000 }, r => {
      if (r.statusCode !== 200) { r.resume(); resolve({ status: r.statusCode === 404 ? 404 : 502 }); return; }
      const chunks = []; let size = 0;
      r.on('data', c => { size += c.length; if (size > 32 * 1024 * 1024) { req.destroy(new Error('too large')); return; } chunks.push(c); });
      r.on('end', () => resolve({ status: 200, body: Buffer.concat(chunks) }));
      r.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('timed out')));
    req.on('error', reject);
  });
}

async function gameFile(req, res, p) {
  if (!session(req)) { res.writeHead(401); res.end(); return; }
  let rel;
  try { rel = decodeURIComponent(p); } catch { res.writeHead(400); res.end(); return; }
  if (!GAME_PATH.test(rel) || rel.includes('..')) { res.writeHead(404); res.end(); return; }
  let body = gameCache.get(rel);
  if (body) { gameCache.delete(rel); gameCache.set(rel, body); }
  else {
    let job = gameFetches.get(rel);
    if (!job) {
      job = fetchGameFile(rel).finally(() => gameFetches.delete(rel));
      gameFetches.set(rel, job);
    }
    let got;
    try { got = await job; } catch (e) { console.warn(`[manager] game file ${rel}: ${e.message}`); res.writeHead(502); res.end(); return; }
    if (got.status !== 200) { res.writeHead(got.status); res.end(); return; }
    body = got.body;
    if (!gameCache.has(rel) && body.length < GAME_CACHE_MAX / 4) {
      gameCache.set(rel, body); gameCacheSize += body.length;
      for (const [k, v] of gameCache) { if (gameCacheSize <= GAME_CACHE_MAX) break; gameCache.delete(k); gameCacheSize -= v.length; }
    }
  }
  // Content-Length matters: the viewer's preloader waits for bytesLoaded to
  // reach bytesTotal.
  res.writeHead(200, { 'Content-Type': 'application/x-shockwave-flash', 'Content-Length': body.length, 'Cache-Control': 'private, max-age=86400' });
  res.end(req.method === 'HEAD' ? undefined : body);
}

// ---- item thumbnails for the Preview -------------------------------------------
//
// The Preview's thumbnail view draws each item's picture in the browser, with
// the same viewer (app.js, "Item thumbnails"), once: the page stores the PNG
// here and every later look, from any browser, gets it from this folder.
// THUMB_DIR (a temporary folder by default: mount one to keep the pictures
// across image updates), THUMB_CACHE_MB (50; the oldest go first).
const THUMB_DIR = env('THUMB_DIR') || path.join(require('os').tmpdir(), 'vibeskua-thumbs');
const THUMB_MAX = (Number(env('THUMB_CACHE_MB')) || 50) * 1024 * 1024;
const THUMB_NAME = /^[0-9a-f]{40}$/;
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
let thumbsChecked = 0;

function thumbFile(name) {
  return THUMB_NAME.test(name) ? path.join(THUMB_DIR, `${name}.png`) : null;
}

function getThumb(req, res, name) {
  if (!session(req)) { res.writeHead(401); res.end(); return; }
  const file = thumbFile(name);
  let body;
  try { body = file && fs.readFileSync(file); } catch { body = null; }
  if (!body) { res.writeHead(404, { 'Cache-Control': 'no-store' }); res.end(); return; }
  // A picture never changes for its name (a hash of the item's art).
  res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': body.length, 'Cache-Control': 'private, max-age=604800' });
  res.end(req.method === 'HEAD' ? undefined : body);
}

async function putThumb(req, res, name) {
  const file = thumbFile(name);
  if (!file) return send(res, 400, { error: 'bad name' });
  const chunks = []; let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > 256 * 1024) return send(res, 413, { error: 'too large' });
    chunks.push(c);
  }
  const body = Buffer.concat(chunks);
  if (!body.subarray(0, 8).equals(PNG_MAGIC)) return send(res, 400, { error: 'not a PNG' });
  fs.mkdirSync(THUMB_DIR, { recursive: true });
  fs.writeFileSync(file, body);
  // Trim to THUMB_CACHE_MB now and then (every 50 pictures), oldest first.
  if (++thumbsChecked % 50 === 1) {
    try {
      const all = fs.readdirSync(THUMB_DIR).filter(f => f.endsWith('.png')).map(f => {
        const st = fs.statSync(path.join(THUMB_DIR, f));
        return { f, size: st.size, at: st.mtimeMs };
      }).sort((a, b) => a.at - b.at);
      let total = all.reduce((s, x) => s + x.size, 0);
      for (const x of all) { if (total <= THUMB_MAX) break; fs.rmSync(path.join(THUMB_DIR, x.f), { force: true }); total -= x.size; }
    } catch (e) { console.warn(`[manager] thumbnails: ${e.message}`); }
  }
  send(res, 200, { ok: true });
}

const server = http.createServer(async (req, res) => {
  const ip = clientIp(req);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
  if (!allowed(ip)) {
    console.warn(`[manager] refused ${ip} (MANAGER_ALLOW)`);
    res.writeHead(403, { 'Content-Type': 'text/plain' });
    res.end('Not allowed from this address. See MANAGER_ALLOW.');
    return;
  }
  let url;
  try { url = new URL(req.url, 'http://manager'); } catch { res.writeHead(400); res.end(); return; }
  const p = url.pathname;
  try {
    if (p.startsWith('/api/') || p === '/login' || p === '/logout') {
      // Every call comes from this page's script with this header: a form
      // or link on another site cannot add it, and a cross-site script would
      // need a CORS preflight, which this server never answers.
      if (req.headers['x-manager'] !== '1') return send(res, 403, { error: 'missing X-Manager header' });
      if (p === '/login' && req.method === 'POST') return await login(req, res, ip);
      if (p === '/logout' && req.method === 'POST') return logout(req, res);
      const s = session(req);
      if (!s) return send(res, 401, { error: 'not logged in' });
      if (p === '/api/session') return send(res, 200, { user: s.user, target: TARGET });
      if (p === '/api/manager/initial-options' && req.method === 'POST') return await initialOptions(req, res, s, ip);
      if (p.startsWith('/api/manager/thumbs/') && req.method === 'PUT') return await putThumb(req, res, p.slice('/api/manager/thumbs/'.length));
      return await relay(req, res, p.slice('/api'.length), url.search, s, ip);
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); res.end(); return; }
    if (p.startsWith('/game/gamefiles/')) return await gameFile(req, res, p);
    if (p.startsWith('/thumbs/') && p.endsWith('.png')) return getThumb(req, res, p.slice('/thumbs/'.length, -'.png'.length));
    serveFile(res, p === '/' ? 'index.html' : decodeURIComponent(p).replace(/^\/+/, ''));
  } catch (e) {
    console.error(`[manager] ${req.method} ${p}: ${e.message}`);
    send(res, 500, { error: 'internal error' });
  }
});

server.listen(PORT, () => {
  console.log(`[manager] listening on :${PORT}, managing ${TARGET}${TOKEN ? ' (with token)' : ''}; allow: ${env('MANAGER_ALLOW') || 'lan'}`);
});

for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  });
}
