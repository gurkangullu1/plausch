// Der Server ist nur Briefkasten: öffentliche Schlüssel und verschlüsselte
// Umschläge, die nach der Zustellung gelöscht werden. Er protokolliert nichts.
import http from 'node:http';
import { readFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomBytes, createHash, createPublicKey, timingSafeEqual, verify } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import * as webpush from 'web-push';
import { createBlobs } from './blobs.js';

const DAY = 864e5, MB = 1024 ** 2;
const LIMITS = { queue: 2000, perSender: 400, keepDays: 30, opks: 100, body: 48_000 };
const NAME = /^[a-z0-9_]{3,20}$/;
const B64 = /^[A-Za-z0-9+/]+={0,2}$/;
const isB64 = (s, bytes) => typeof s === 'string' && B64.test(s) && Buffer.from(s, 'base64').length === bytes;
const isId = (s) => typeof s === 'string' && /^[A-Za-z0-9+/=-]{8,40}$/.test(s);
const okSpk = (k) => k && isId(k.id) && isB64(k.pub, 32) && isB64(k.sig, 64);
const okOpks = (a) => Array.isArray(a) && a.length <= LIMITS.opks && a.every((k) => k && isId(k.id) && isB64(k.pub, 32));

// Nur echte Push-Dienste, sonst könnte man den Server beliebige Adressen aufrufen lassen.
const PUSH_HOST = /^(fcm\.googleapis\.com|([a-z0-9-]+\.)*(push\.apple\.com|push\.services\.mozilla\.com|notify\.windows\.com))$/;
function okSub(s) {
  try {
    const u = new URL(s.endpoint);
    return s.endpoint.length < 1000 && u.protocol === 'https:' && !u.port && !u.username && PUSH_HOST.test(u.hostname);
  } catch { return false; }
}
const sha = (s) => createHash('sha256').update(String(s ?? '')).digest();

function verifyAuth(edPub, host, name, nonce, sig) {
  try {
    const key = createPublicKey({ format: 'jwk', key: { kty: 'OKP', crv: 'Ed25519', x: Buffer.from(edPub, 'base64').toString('base64url') } });
    return verify(null, Buffer.from(`Plausch-Auth-v1|${host}|${name}|${nonce}`), key, Buffer.from(sig, 'base64'));
  } catch { return false; }
}

// Zählt Ereignisse pro Zeitfenster, nur im Arbeitsspeicher.
function limiter(max, ms) {
  const m = new Map();
  setInterval(() => { const t = Date.now(); for (const [k, v] of m) if (v.end < t) m.delete(k); }, 60_000).unref();
  return (key) => {
    const t = Date.now(); let v = m.get(key);
    if (!v || v.end < t) m.set(key, v = { n: 0, end: t + ms });
    return ++v.n <= max;
  };
}

const root = dirname(fileURLToPath(import.meta.url));
const TYPES = { 'index.html': 'text/html; charset=utf-8', 'app.js': 'text/javascript; charset=utf-8', 'sw.js': 'text/javascript; charset=utf-8', 'style.css': 'text/css; charset=utf-8', 'manifest.webmanifest': 'application/manifest+json', 'figtree.woff2': 'font/woff2', 'icon.svg': 'image/svg+xml', 'icon-512.png': 'image/png' };

export function createServer({ dbPath = ':memory:', publicHost = '', trustProxy = false, registerLimit = 30, inviteCode = '', maxFileMb = 200, maxUserMb = 2000, maxTotalMb = 20000, pushDelay = 5000, sendPush = webpush.sendNotification } = {}) {
  if (dbPath !== ':memory:') mkdirSync(dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA secure_delete=ON;
    CREATE TABLE IF NOT EXISTS users(name TEXT PRIMARY KEY, ed TEXT, ik TEXT, ikSig TEXT, spk TEXT);
    CREATE TABLE IF NOT EXISTS opks(name TEXT, id TEXT, pub TEXT, PRIMARY KEY(name,id));
    CREATE TABLE IF NOT EXISTS gone(name TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS queue(seq INTEGER PRIMARY KEY AUTOINCREMENT, cid TEXT, sender TEXT, rcpt TEXT, body TEXT, ts INTEGER, UNIQUE(sender,rcpt,cid));
    CREATE TABLE IF NOT EXISTS push(name TEXT PRIMARY KEY, sub TEXT);
    CREATE TABLE IF NOT EXISTS config(k TEXT PRIMARY KEY, v TEXT);
    CREATE INDEX IF NOT EXISTS q_rcpt ON queue(rcpt,seq);`);
  const q = Object.fromEntries(Object.entries({
    user: 'SELECT * FROM users WHERE name=?', gone: 'SELECT 1 FROM gone WHERE name=?',
    names: 'SELECT name FROM users ORDER BY name',
    addUser: 'INSERT INTO users VALUES(?,?,?,?,?)', setSpk: 'UPDATE users SET spk=? WHERE name=?',
    addOpk: 'INSERT OR IGNORE INTO opks VALUES(?,?,?)', nOpk: 'SELECT count(*) n FROM opks WHERE name=?',
    popOpk: 'DELETE FROM opks WHERE rowid=(SELECT rowid FROM opks WHERE name=? LIMIT 1) RETURNING id,pub',
    push: 'INSERT OR IGNORE INTO queue(cid,sender,rcpt,body,ts) VALUES(?,?,?,?,?) RETURNING seq',
    nAll: 'SELECT count(*) n FROM queue WHERE rcpt=?', nFrom: 'SELECT count(*) n FROM queue WHERE rcpt=? AND sender=?',
    newer: 'SELECT 1 FROM queue WHERE rcpt=? AND seq>=? LIMIT 1',
    pending: 'SELECT * FROM queue WHERE rcpt=? ORDER BY seq', ack: 'DELETE FROM queue WHERE seq=? AND rcpt=?',
    setPush: 'INSERT OR REPLACE INTO push VALUES(?,?)', getPush: 'SELECT sub FROM push WHERE name=?', rmPush: 'DELETE FROM push WHERE name=?',
    expire: 'DELETE FROM queue WHERE ts<?',
    rmUser: 'DELETE FROM users WHERE name=?', rmOpk: 'DELETE FROM opks WHERE name=?',
    rmQ: 'DELETE FROM queue WHERE rcpt=? OR sender=?', bury: 'INSERT OR IGNORE INTO gone VALUES(?)',
  }).map(([k, s]) => [k, db.prepare(s)]));
  const atomic = (fn) => { db.exec('BEGIN'); try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } };

  const blobs = createBlobs(db, {
    dir: dbPath === ':memory:' ? '' : `${dirname(dbPath)}/blobs`,
    maxFile: maxFileMb * MB, maxUser: maxUserMb * MB, maxTotal: maxTotalMb * MB, keepMs: LIMITS.keepDays * DAY,
  });
  let vapid = db.prepare("SELECT v FROM config WHERE k='vapid'").get()?.v;
  if (!vapid) db.prepare("INSERT INTO config VALUES('vapid',?)").run(vapid = JSON.stringify(webpush.generateVAPIDKeys()));
  vapid = { subject: `https://${publicHost || 'plausch.invalid'}`, ...JSON.parse(vapid) };

  const online = new Map(), nudges = new Map();
  // Holt das Handy eine Nachricht nicht in wenigen Sekunden ab, wird es angestupst (ohne Inhalt).
  function nudge(name, seq) {
    if (nudges.has(name) || !q.getPush.get(name)) return;
    nudges.set(name, setTimeout(async () => {
      nudges.delete(name);
      const row = q.getPush.get(name);
      if (!row || !q.newer.get(name, seq)) return;
      try { await sendPush(JSON.parse(row.sub), null, { vapidDetails: vapid, TTL: 86400, urgency: 'high', timeout: 10_000 }); }
      catch (e) { if ((e.statusCode === 404 || e.statusCode === 410) && server.listening && q.getPush.get(name)?.sub === row.sub) q.rmPush.run(name); }
    }, pushDelay));
  }
  const limReg = limiter(registerLimit, 36e5), limConn = limiter(120, 6e4), limLookup = limiter(40, 6e5), limSend = limiter(60, 1e4), limInvite = limiter(20, 36e5), limBlob = limiter(100, 6e5);
  const hostOf = (req) => publicHost || req.headers.host;
  const ipOf = (req) => (trustProxy && req.headers['x-forwarded-for']?.split(',').at(-1).trim()) || req.socket.remoteAddress;

  const server = http.createServer((req, res) => {
    const host = hostOf(req) ?? '';
    const safeHost = /^[A-Za-z0-9.:[\]-]+$/.test(host) ? host : '';
    res.setHeader('Content-Security-Policy', `default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob:; media-src blob:; font-src 'self'; manifest-src 'self'; connect-src 'self' ws://${safeHost} wss://${safeHost}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; require-trusted-types-for 'script'; trusted-types plausch-sw`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(self)');
    res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    res.setHeader('Cache-Control', 'no-cache');
    if (req.url === '/health') { res.writeHead(200); return res.end('ok'); }
    if (blobs.handle(req, res)) return;
    const file = req.url.split('?')[0].slice(1) || 'index.html';
    if (req.method !== 'GET' || !Object.hasOwn(TYPES, file)) { res.writeHead(404); return res.end(); }
    try {
      const body = readFileSync(`${root}/public/${file}`);
      res.writeHead(200, { 'Content-Type': TYPES[file] }); res.end(body);
    } catch { res.writeHead(404); res.end(); }
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
  server.on('upgrade', (req, socket, head) => {
    let origin = null;
    try { origin = new URL(req.headers.origin).host; } catch {}
    if (req.url !== '/ws' || origin !== hostOf(req) || !limConn(ipOf(req))) return socket.destroy();
    wss.handleUpgrade(req, socket, head, (ws) => connect(ws, req));
  });

  // Nur auf privaten Servern mit Einladungscode sehen sich alle Mitglieder gegenseitig.
  const membersChanged = () => { if (inviteCode) for (const ws of online.values()) if (ws.readyState === 1) ws.send('{"t":"members"}'); };
  const deliver = (ws, r) => ws.send(JSON.stringify({ t: 'msg', seq: r.seq, cid: r.cid, from: r.sender, ts: r.ts, body: JSON.parse(r.body) }));

  function connect(ws, req) {
    const nonce = randomBytes(24).toString('base64'), host = hostOf(req), ip = ipOf(req);
    let me = null, attempts = 0;
    ws.alive = true;
    ws.on('pong', () => { ws.alive = true; });
    ws.on('error', () => {});
    const deadline = setTimeout(() => me || ws.close(), 15_000);
    ws.on('close', () => { clearTimeout(deadline); if (me && online.get(me) === ws) online.delete(me); });

    const login = (name) => {
      me = name;
      online.get(name)?.close(4001, 'replaced');
      online.set(name, ws);
      // erst antworten, dann den Briefkasten leeren
      setImmediate(() => { for (const r of q.pending.all(name)) if (ws.readyState === 1) deliver(ws, r); });
      return { opks: q.nOpk.get(name).n, vapid: vapid.publicKey };
    };

    const publicOps = {
      register(m) {
        if (!NAME.test(m.name) || !isB64(m.ed, 32) || !isB64(m.ik, 32) || !isB64(m.ikSig, 64) || !okSpk(m.spk) || !okOpks(m.opks)) throw 'invalid';
        if (!verifyAuth(m.ed, host, m.name, nonce, m.sig)) throw 'auth';
        if (inviteCode && !timingSafeEqual(sha(m.invite), sha(inviteCode))) throw limInvite(ip) ? 'invite' : 'slow';
        if (q.user.get(m.name) || q.gone.get(m.name)) throw 'taken';
        if (!limReg(ip)) throw 'slow';
        atomic(() => {
          q.addUser.run(m.name, m.ed, m.ik, m.ikSig, JSON.stringify(m.spk));
          for (const k of m.opks) q.addOpk.run(m.name, k.id, k.pub);
        });
        membersChanged();
        return login(m.name);
      },
      auth(m) {
        const u = typeof m.name === 'string' && q.user.get(m.name);
        if (!u || !verifyAuth(u.ed, host, m.name, nonce, m.sig)) throw 'auth';
        return login(m.name);
      },
    };
    const ops = {
      prekeys(m) {
        if (!okSpk(m.spk) || !okOpks(m.opks) || q.nOpk.get(me).n + m.opks.length > LIMITS.opks) throw 'invalid';
        atomic(() => { q.setSpk.run(JSON.stringify(m.spk), me); for (const k of m.opks) q.addOpk.run(me, k.id, k.pub); });
        return {};
      },
      members() { return { names: inviteCode ? q.names.all().map((u) => u.name) : [] }; },
      bundle(m) {
        if (!limLookup(me)) throw 'slow';
        const u = typeof m.name === 'string' && q.user.get(m.name);
        if (!u) throw 'nouser';
        return { bundle: { name: u.name, ed: u.ed, ik: u.ik, ikSig: u.ikSig, spk: JSON.parse(u.spk), opk: q.popOpk.get(u.name) ?? null } };
      },
      send(m) {
        if (!limSend(me)) throw 'slow';
        const body = JSON.stringify(m.body);
        if (typeof m.to !== 'string' || !isId(m.cid) || !m.body || typeof m.body !== 'object' || body.length > LIMITS.body) throw 'invalid';
        if (!q.user.get(m.to)) throw 'nouser';
        if (q.nAll.get(m.to).n >= LIMITS.queue || q.nFrom.get(m.to, me).n >= LIMITS.perSender) throw 'full';
        const ts = Date.now(), row = q.push.get(m.cid, me, m.to, body, ts);
        if (row && !m.quiet) nudge(m.to, row.seq);
        const peer = online.get(m.to);
        if (row && peer?.readyState === 1) deliver(peer, { seq: row.seq, cid: m.cid, sender: me, ts, body });
        return {};
      },
      blob(m) { if (!limBlob(me)) throw 'slow'; return blobs.create(me, m.size); },
      ack(m) { if (Number.isSafeInteger(m.seq)) q.ack.run(m.seq, me); return {}; },
      push(m) {
        if (m.sub === null) q.rmPush.run(me);
        else if (okSub(m.sub)) q.setPush.run(me, JSON.stringify({ endpoint: m.sub.endpoint }));
        else throw 'invalid';
        return {};
      },
      // Der Name bleibt gesperrt, damit ihn niemand übernehmen und sich ausgeben kann.
      delete() {
        atomic(() => { q.rmUser.run(me); q.rmOpk.run(me); q.rmPush.run(me); q.rmQ.run(me, me); q.bury.run(me); });
        blobs.removeOwner(me);
        membersChanged();
        setImmediate(() => ws.close());
        return {};
      },
    };

    ws.on('message', (raw) => {
      let m;
      try { m = JSON.parse(raw); } catch { return ws.close(); }
      if (!m || typeof m !== 'object') return ws.close();
      if (!me && ++attempts > 5) return ws.close();
      const table = me ? ops : publicOps;
      let out;
      try {
        if (!Object.hasOwn(table, m.t)) throw 'invalid';
        if (me && online.get(me) !== ws) throw 'auth';
        out = { ok: true, ...table[m.t](m) };
      } catch (e) { out = { ok: false, err: typeof e === 'string' ? e : 'server' }; }
      if (ws.readyState === 1) ws.send(JSON.stringify({ t: 'res', rid: m.rid, ...out }));
    });
    ws.send(JSON.stringify({ t: 'hello', nonce, host }));
  }

  const beat = setInterval(() => { for (const ws of wss.clients) { if (!ws.alive) ws.terminate(); else { ws.alive = false; ws.ping(); } } }, 30_000);
  const expire = () => { q.expire.run(Date.now() - LIMITS.keepDays * DAY); blobs.expire(); };
  expire();
  const sweep = setInterval(expire, 36e5);
  server.on('close', () => { clearInterval(beat); clearInterval(sweep); for (const t of nudges.values()) clearTimeout(t); for (const ws of wss.clients) ws.terminate(); db.close(); });
  server.stop = () => { for (const ws of wss.clients) ws.terminate(); server.closeAllConnections(); return new Promise((r) => server.close(r)); };
  server.db = db; server.blobDir = blobs.dir;
  return server;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT) || 3000, bind = process.env.BIND || '127.0.0.1';
  const num = (k) => Number(process.env[k]) || undefined;
  const server = createServer({
    dbPath: process.env.DB_PATH || `${root}/data/plausch.db`,
    publicHost: process.env.PUBLIC_HOST || '', trustProxy: process.env.TRUST_PROXY === '1',
    inviteCode: process.env.INVITE_CODE || '',
    maxFileMb: num('MAX_FILE_MB'), maxUserMb: num('MAX_USER_MB'), maxTotalMb: num('MAX_TOTAL_MB'),
  }).listen(port, bind, () => console.log(`Plausch läuft: http://localhost:${port}`));
  for (const s of ['SIGTERM', 'SIGINT']) process.once(s, () => server.stop().then(() => process.exit(0)));
}
