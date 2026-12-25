// Ablage für verschlüsselte Dateien. Der Server kennt weder Schlüssel noch Dateinamen oder -art.
// Die 256-Bit-Adresse steht nur in der verschlüsselten Nachricht und dient als Zugriffsrecht.
import { mkdirSync, mkdtempSync, appendFileSync, createReadStream, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, timingSafeEqual } from 'node:crypto';

const PIECE = 1024 * 1024 + 16; // 1 MiB Inhalt + 16 Byte Prüfsumme
const UPLOAD_MS = 864e5;

export function createBlobs(db, { dir, maxFile, maxUser, maxTotal, keepMs }) {
  dir ? mkdirSync(dir, { recursive: true }) : (dir = mkdtempSync(join(tmpdir(), 'plausch-')));
  db.exec(`CREATE TABLE IF NOT EXISTS blobs(id TEXT PRIMARY KEY, owner TEXT, up TEXT, size INTEGER, have INTEGER, ts INTEGER);
    CREATE INDEX IF NOT EXISTS b_owner ON blobs(owner);`);
  const q = {
    get: db.prepare('SELECT * FROM blobs WHERE id=?'),
    add: db.prepare('INSERT INTO blobs VALUES(?,?,?,?,0,?)'),
    have: db.prepare('UPDATE blobs SET have=?, ts=? WHERE id=?'),
    rm: db.prepare('DELETE FROM blobs WHERE id=?'),
    total: db.prepare('SELECT coalesce(sum(size),0) n FROM blobs'),
    user: db.prepare('SELECT coalesce(sum(size),0) n FROM blobs WHERE owner=?'),
    owned: db.prepare('SELECT id FROM blobs WHERE owner=?'),
    old: db.prepare('SELECT id FROM blobs WHERE ts<? OR (have<size AND ts<?)'),
  };
  const path = (id) => join(dir, id);
  const remove = (id) => { q.rm.run(id); rmSync(path(id), { force: true }); };

  function put(req, res, b, index, reply) {
    const up = Buffer.from(String(req.headers['x-upload'] ?? ''));
    if (up.length !== b.up.length || !timingSafeEqual(up, Buffer.from(b.up))) { reply(403); return req.destroy(); }
    const parts = []; let n = 0;
    req.on('data', (d) => { n += d.length; if (n > PIECE) req.destroy(); else parts.push(d); });
    req.on('error', () => {});
    req.on('end', () => {
      try {
        const now = q.get.get(b.id);
        if (!now) return reply(404);
        const next = Math.ceil(now.have / PIECE);
        if (index !== next || now.have >= now.size) return reply(409, { next });
        if (n !== Math.min(PIECE, now.size - now.have)) return reply(400);
        truncateSync(path(b.id), now.have); // Reste eines abgebrochenen Schreibvorgangs entfernen
        appendFileSync(path(b.id), Buffer.concat(parts));
        q.have.run(now.have + n, Date.now(), b.id);
        reply(200, { next: next + 1 });
      } catch { if (!res.headersSent) reply(500); }
    });
  }

  return {
    dir,
    create(owner, size) {
      if (!Number.isSafeInteger(size) || size < 17) throw 'invalid';
      if (size > maxFile * 1.001 + 16) throw 'toobig';
      if (q.user.get(owner).n + size > maxUser || q.total.get().n + size > maxTotal) throw 'storage';
      const id = randomBytes(32).toString('hex'), up = randomBytes(32).toString('hex');
      writeFileSync(path(id), '', { mode: 0o600 });
      q.add.run(id, owner, up, size, Date.now());
      return { id, up };
    },
    removeOwner(owner) { for (const b of q.owned.all(owner)) remove(b.id); },
    expire() { const t = Date.now(); for (const b of q.old.all(t - keepMs, t - UPLOAD_MS)) remove(b.id); },
    // Liefert false, wenn die Adresse nicht zur Dateiablage gehört.
    handle(req, res) {
      const m = req.url.match(/^\/blob\/([0-9a-f]{64})(?:\/(\d{1,6}))?$/);
      if (!m) return false;
      const reply = (code, body) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(body ? JSON.stringify(body) : ''); };
      const b = q.get.get(m[1]), index = Number(m[2]);
      if (!b) reply(404);
      else if (req.method === 'PUT' && m[2]) put(req, res, b, index, reply);
      else if (b.have < b.size) reply(404);
      else if (req.method === 'DELETE' && !m[2]) { remove(b.id); reply(200, {}); }
      else if (req.method === 'GET' && m[2] && index * PIECE < b.size) {
        const start = index * PIECE, end = Math.min(start + PIECE, b.size) - 1;
        const s = createReadStream(path(b.id), { start, end });
        s.on('error', () => res.destroy());
        s.on('open', () => { res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': end - start + 1, 'Cache-Control': 'no-store' }); s.pipe(res); });
        res.on('close', () => s.destroy());
      } else reply(404);
      return true;
    },
  };
}
