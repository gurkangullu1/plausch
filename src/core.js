// App-Logik ohne Oberfläche: Verbindung, Postausgang, Posteingang.
import * as C from './crypto.js';
import { Vault, putPiece, getPiece, keepOnly } from './vault.js';
import * as F from './files.js';
import { Groups } from './groups.js';

const DAY = 864e5;
export const TTLS = [0, 3600e3, DAY, 7 * DAY, 30 * DAY];
export const MAX_TEXT = 4000;
const uid = () => crypto.randomUUID();
export function parseLoc(l) {
  const ok = l && [l.lat, l.lon, l.acc].every(Number.isFinite) && Math.abs(l.lat) <= 90 && Math.abs(l.lon) <= 180 && l.acc >= 0;
  return ok ? { lat: +l.lat.toFixed(6), lon: +l.lon.toFixed(6), acc: Math.min(Math.round(l.acc), 1e6) } : null;
}

export const freshData = (name, invite = '') => ({
  name, invite, registered: false, keys: C.createKeys(), contacts: {}, outbox: [], recent: [],
  settings: { autoLock: 5, readReceipts: true, receiptsAsked: true, defaultTtl: 0, notify: false, strangers: true },
});

export class Core {
  constructor(vault, onChange, onMessage) {
    this.vault = vault; this.onChange = onChange; this.onMessage = onMessage;
    this.online = false; this.dead = false; this.superseded = false;
    this.waiting = new Map(); this.chain = Promise.resolve(); this.rid = 0; this.backoff = 1000;
    this.busy = new Set(); this.progress = new Map();
    this.gc();
    this.sweeper = setInterval(() => this.sweep(), 1000);
  }
  get d() { return this.vault.data; }

  // Alle Änderungen am Zustand laufen nacheinander und werden sofort gespeichert.
  run(fn) {
    const p = this.chain.then(async () => {
      if (this.dead) return;
      const r = await fn();
      await this.vault.save();
      this.onChange();
      return r;
    });
    this.chain = p.catch(() => {});
    return p;
  }

  // ---------- Verbindung ----------
  connect() {
    if (this.dead) return;
    this.superseded = false;
    clearTimeout(this.timer);
    const ws = this.ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
    return new Promise((done) => {
      ws.onmessage = async (e) => {
        const m = JSON.parse(e.data);
        if (m.t === 'res') { const w = this.waiting.get(m.rid); this.waiting.delete(m.rid); w?.(m); }
        else if (m.t === 'msg') this.receive(ws, m).catch(console.error);
        else if (m.t === 'members') this.loadMembers();
        else if (m.t === 'hello') {
          const err = await this.login(m.nonce).catch(() => 'offline');
          if (!err) { this.online = true; this.backoff = 1000; this.onOnline?.(); this.onChange(); this.flush(); this.upload(); this.loadMembers(); this.meet(); }
          done(err);
          if (err) ws.close();
        }
      };
      ws.onclose = (e) => {
        if (ws !== this.ws) return;
        this.online = false;
        for (const w of this.waiting.values()) w({ ok: false, err: 'offline' });
        this.waiting.clear();
        done('offline');
        if (this.dead) return;
        if (e.code === 4001) this.superseded = true;
        else { this.timer = setTimeout(() => this.connect(), this.backoff); this.backoff = Math.min(this.backoff * 2, 30_000); }
        this.onChange();
      };
    });
  }
  ask(t, body = {}) {
    if (this.ws?.readyState !== 1) return Promise.resolve({ ok: false, err: 'offline' });
    return new Promise((ok) => { const rid = ++this.rid; this.waiting.set(rid, ok); this.ws.send(JSON.stringify({ ...body, t, rid })); });
  }
  async login(nonce) {
    const { keys, name } = this.d, sig = C.signAuth(keys, location.host, name, nonce);
    let r;
    if (!this.d.registered) {
      r = await this.ask('register', { name, invite: this.d.invite, sig, ed: keys.ed, ik: keys.ik, ikSig: keys.ikSig, spk: C.pubOnly(keys.spks[0]), opks: keys.opks.map(C.pubOnly) });
      // Falls die Antwort auf eine frühere Registrierung verloren ging: normal anmelden.
      if (r.err === 'taken' && (r = await this.ask('auth', { name, sig })).err) return 'taken';
      if (r.err) return r.err;
      await this.run(() => { this.d.registered = true; });
    } else {
      r = await this.ask('auth', { name, sig });
      if (r.err) return r.err;
    }
    this.vapid = r.vapid;
    this.renewKeys(r.opks).catch(console.error);
    return null;
  }
  async renewKeys(left) {
    const { keys } = this.d, old = Date.now() - keys.spks[0].ts > 7 * DAY;
    if (left >= 20 && !old) return;
    const opks = left < 20 ? C.createOneTimeKeys(50) : [];
    await this.run(() => {
      if (old) keys.spks = [C.createSignedPreKey(keys), ...keys.spks].filter((k, i) => !i || Date.now() - k.ts < 45 * DAY);
      keys.opks = [...keys.opks, ...opks].slice(-300);
    });
    await this.ask('prekeys', { spk: C.pubOnly(keys.spks[0]), opks: opks.map(C.pubOnly) });
  }

  // ---------- Kontakte ----------
  async loadMembers() {
    const r = await this.ask('members');
    if (!r.ok || this.dead) return;
    const names = r.names.filter((n) => typeof n === 'string' && /^[a-z0-9_]{3,20}$/.test(n) && n !== this.d.name);
    if (String(names) !== String(this.d.members ?? [])) await this.run(() => { this.d.members = names; });
  }
  // Mitglieder, mit denen es noch keinen sichtbaren Chat gibt
  get people() {
    const has = (n) => { const c = Object.hasOwn(this.d.contacts, n) && this.d.contacts[n]; return c && (!c.hidden || c.blocked); };
    return (this.d.members ?? []).filter((n) => !has(n));
  }
  contact(name, id, accepted) {
    return this.d.contacts[name] = {
      name, ed: id.ed, ik: id.ik, accepted, verified: false, blocked: false, hidden: false,
      sessions: [], seen: [], msgs: [], unread: 0, ttl: this.d.settings.defaultTtl, at: Date.now(),
    };
  }
  async add(name) {
    if (name === this.d.name) return 'self';
    const known = Object.hasOwn(this.d.contacts, name) && this.d.contacts[name];
    if (known) { await this.run(() => { known.hidden = false; known.accepted = true; }); return null; }
    const r = await this.ask('bundle', { name });
    if (!r.ok) return r.err;
    return this.run(() => {
      if (Object.hasOwn(this.d.contacts, name)) { this.d.contacts[name].accepted = true; return null; } // kam gerade selbst an
      let s;
      try { s = C.startSession(this.d.keys, r.bundle); } catch { return 'badkeys'; }
      const c = this.contact(name, r.bundle, true);
      c.sessions = [s]; c.seen = [s.sid];
      if (c.ttl) { this.queue(c, { k: 'ttl', ttl: c.ttl }); this.note(c, { ttl: c.ttl, me: true }); }
      return null;
    }).then((x) => { this.flush(); return x; });
  }

  // ---------- Senden ----------
  queue(c, payload, msgId = null, chat = c.name) {
    const body = C.encrypt(c.sessions[0], this.d.name, c.name, payload);
    this.d.outbox.push({ cid: uid(), to: c.name, body, msgId, chat, quiet: !['text', 'file', 'loc', 'state'].includes((payload.p ?? payload).k) });
  }
  // Einen Inhalt an eine Person oder eine Gruppe senden.
  post(c, m, payload) {
    if (c.group) { Object.assign(m, { due: this.others(c), got: [], seen: [] }); this.cast(c, payload, m.id); }
    else { this.queue(c, payload, m.id); this.syncPic(c); }
  }
  okTtl(t) { return TTLS.includes(t) ? t : 0; }
  note(c, sys) { c.msgs.push({ id: uid(), sys, ts: Date.now() }); c.at = Date.now(); }
  async send(c, text, loc = null) {
    await this.run(() => {
      const now = Date.now(), m = { id: uid(), me: true, text, ...(loc && { loc }), ts: now, st: 'wait', exp: c.ttl ? now + c.ttl : 0 };
      c.msgs.push(m); c.at = now;
      this.post(c, m, loc ? { k: 'loc', id: m.id, loc, ttl: c.ttl } : { k: 'text', id: m.id, text, ttl: c.ttl });
    });
    this.meet();
  }
  async setTtl(c, ttl) {
    await this.run(() => { c.ttl = ttl; if (c.group) this.cast(c, { k: 'ttl', ttl }); else this.queue(c, { k: 'ttl', ttl }); this.note(c, { ttl, me: true }); });
    this.meet();
  }
  async flush() {
    if (this.flushing) return;
    this.flushing = true;
    try {
      while (!this.dead && this.online && this.d.outbox.length) {
        const o = this.d.outbox[0], r = await this.ask('send', { to: o.to, cid: o.cid, body: o.body, quiet: o.quiet });
        if (this.dead || r.err === 'offline') break;
        if (r.err === 'slow' || r.err === 'server') { setTimeout(() => this.flush(), 4000); break; }
        await this.run(() => {
          this.d.outbox = this.d.outbox.filter((x) => x !== o);
          const chat = this.d.contacts[o.chat ?? o.to], m = o.msgId && chat?.msgs.find((x) => x.id === o.msgId);
          if (chat?.group && !r.ok) this.undelivered(o, r.err);
          else if (m && m.st === 'wait') m.st = r.ok ? 'sent' : 'fail';
        });
      }
    } finally { this.flushing = false; }
  }

  // ---------- Profilbild ----------
  // Geht nur an Menschen, denen man schreibt oder die man angenommen hat.
  syncPic(c) {
    if (c.group) return;
    const { img = null, ver = '' } = this.d.pic ?? {};
    if (!c.accepted || c.blocked || (c.picSent ?? '') === ver) return;
    this.queue(c, { k: 'pic', img }); c.picSent = ver;
  }
  async setPic(img) {
    await this.run(() => {
      this.d.pic = { img, ver: uid() };
      for (const c of Object.values(this.d.contacts)) if (c.msgs.some((m) => !m.sys) || c.picSent) this.syncPic(c);
    });
    this.flush();
  }

  // ---------- Dateien ----------
  async sendFile(c, { blob, name, mime, w = 0, h = 0 }) {
    const lid = uid(), key = F.newKey(), n = F.chunksOf(blob.size), id = uid(), ttl = c.ttl;
    this.busy.add(lid);
    try {
      const seal = await F.sealer(key, blob.size);
      for (let i = 0; i < n; i++) {
        if (this.dead) return;
        await putPiece(lid, i, await seal(i, await blob.slice(i * F.CHUNK, (i + 1) * F.CHUNK).arrayBuffer()));
      }
      await this.run(() => {
        c.msgs.push({ id, me: true, text: '', ts: Date.now(), st: 'up', ttl, exp: 0, file: { lid, key, name: name.slice(-120), mime, size: blob.size, w, h, have: true } });
        c.at = Date.now();
      });
    } finally { this.busy.delete(lid); }
    this.upload();
  }
  // Lädt nacheinander hoch und macht nach Abbruch oder Neustart an derselben Stelle weiter.
  async upload() {
    if (this.uploading) return;
    this.uploading = true;
    try {
      while (!this.dead && this.online) {
        const [c, m] = Object.values(this.d.contacts).flatMap((x) => x.msgs.filter((y) => y.st === 'up').map((y) => [x, y])).sort((a, b) => a[1].ts - b[1].ts)[0] ?? [];
        if (!m) break;
        const r = await this.uploadOne(c, m).catch((e) => { console.info('Upload pausiert:', e.message); return 'later'; });
        if (this.dead) break;
        if (r === 'later') { setTimeout(() => this.dead || this.upload(), 3000); break; }
        if (r === 'again') continue;
        await this.run(() => {
          if (!c.msgs.includes(m)) return;
          if (r) { m.st = 'fail'; m.why = r; return; }
          const { srv, key, name, mime, size, w, h } = m.file;
          m.st = 'wait'; delete m.file.up;
          if (m.ttl) m.exp = Date.now() + m.ttl;
          this.post(c, m, { k: 'file', id: m.id, ttl: m.ttl, file: { srv, key, name, mime, size, w, h } });
        });
        this.meet();
      }
    } finally { this.uploading = false; }
  }
  async uploadOne(c, m) {
    const f = m.file, n = F.chunksOf(f.size);
    if (!f.up) {
      const r = await this.ask('blob', { size: F.sealedSize(f.size) });
      if (['offline', 'slow', 'server'].includes(r.err)) return 'later';
      if (!r.ok) return r.err;
      await this.run(() => { f.srv = r.id; f.up = r.up; });
    }
    try {
      for (let i = 0; i < n;) {
        if (this.dead || !c.msgs.includes(m)) return 'again';
        this.step(f.lid, i / n);
        const body = await getPiece(f.lid, i);
        if (!body) return 'missing';
        const r = await fetch(`/blob/${f.srv}/${i}`, { method: 'PUT', headers: { 'X-Upload': f.up }, body });
        if (r.status === 404) { await this.run(() => { delete f.up; }); return 'again'; } // auf dem Server abgelaufen
        if (r.status !== 200 && r.status !== 409) return 'later';
        i = (await r.json()).next;
      }
    } finally { this.progress.delete(f.lid); }
    return null;
  }
  step(lid, x) { this.progress.set(lid, x); if (!this.dead) this.onChange(); }
  async download(c, m) {
    const f = m.file;
    if (f.have || f.gone || this.busy.has(f.lid) || !this.online) return;
    this.busy.add(f.lid);
    try {
      const n = F.chunksOf(f.size), open = await F.opener(f.key, f.size);
      for (let i = 0; i < n; i++) {
        if (this.dead) return;
        this.step(f.lid, i / n);
        const r = await fetch(`/blob/${f.srv}/${i}`);
        if (r.status === 404) return void await this.run(() => { f.gone = true; });
        if (!r.ok) throw new Error('offline');
        const data = await r.arrayBuffer();
        try { await open(i, data); } catch { return void await this.run(() => { f.gone = true; }); }
        await putPiece(f.lid, i, data);
      }
      this.progress.delete(f.lid);
      await this.run(() => { f.have = true; });
      if (!this.dead && !f.keep) await fetch(`/blob/${f.srv}`, { method: 'DELETE' }).catch(() => {}); // abgeholt, der Server braucht sie nicht mehr
    } finally { this.busy.delete(f.lid); this.progress.delete(f.lid); if (!this.dead) this.onChange(); }
  }
  async readFile(f) {
    const open = await F.opener(f.key, f.size), parts = [];
    for (let i = 0; i < F.chunksOf(f.size); i++) {
      const x = await getPiece(f.lid, i);
      if (!x) throw new Error('missing');
      parts.push(new Blob([await open(i, x)]));
    }
    return new Blob(parts, { type: f.mime });
  }
  async gc() {
    const ids = new Set(this.busy);
    for (const c of Object.values(this.d.contacts)) for (const m of c.msgs) if (m.file) ids.add(m.file.lid);
    await keepOnly(ids).catch(console.warn);
  }

  // ---------- Empfangen ----------
  async receive(ws, env) {
    let alertFor = null;
    await this.run(() => {
      const mark = `${env.from}|${env.cid}`;
      if (this.d.recent.includes(mark)) return;
      this.d.recent = [...this.d.recent, mark].slice(-3000);
      const known = Object.hasOwn(this.d.contacts, env.from) ? this.d.contacts[env.from] : null;
      try { alertFor = this.open(env, known); }
      catch (e) {
        console.warn('Nachricht verworfen:', e.message);
        if (known && known.accepted && !known.blocked) { this.note(known, { bad: e.message === 'identity-changed' ? 'identity' : 'decrypt' }); }
      }
    });
    if (this.dead) return; // nicht bestätigt: kommt nach dem Entsperren erneut
    if (ws.readyState === 1) ws.send(JSON.stringify({ t: 'ack', seq: env.seq }));
    this.meet();
    if (alertFor) this.onMessage(alertFor);
  }
  open(env, c) {
    const { keys, name, settings } = this.d, m = env.body, now = Date.now();
    let s = c?.sessions.find((x) => x.sid === m.sid), fresh = false;
    if (!s) {
      if (!m.init || c?.seen.includes(m.sid)) throw new Error('no-session');
      // Schlüssel sind fest an den Namen gebunden. Eine Abweichung wird nie still akzeptiert.
      if (c && (c.ed !== m.init.ed || c.ik !== m.init.ik)) throw new Error('identity-changed');
      s = C.acceptSession(keys, m); fresh = true;
    }
    const { session, payload: p } = C.decrypt(s, env.from, name, m);
    if (fresh && m.init.opk) keys.opks = keys.opks.filter((k) => k.id !== m.init.opk);
    if (!c) {
      const g = p?.k === 'g' && Object.hasOwn(this.d.contacts, `#${p.g}`) && this.d.contacts[`#${p.g}`];
      if (!settings.strangers && !g?.members.includes(env.from)) return null;
      c = this.contact(env.from, m.init, false);
      c.ttl = 0;
      c.hidden = true; // erst eine echte Nachricht macht die Anfrage sichtbar
    }
    c.sessions = [session, ...c.sessions.filter((x) => x.sid !== m.sid)].slice(0, 5);
    if (fresh) c.seen.push(m.sid);
    if (c.blocked || !p || typeof p !== 'object') return null;

    const ids = Array.isArray(p.ids) ? p.ids : [];
    if (p.k === 'g') return this.openGroup(c, p.g, p.p, env.ts);
    const got = this.content(p, env.ts);
    if (got) {
      c.msgs.push(got);
      c.unread++; c.at = now; c.hidden = false;
      if (c.accepted) this.queue(c, { k: 'dlv', ids: [p.id] });
      return c;
    }
    if (p.k === 'ttl' && TTLS.includes(p.ttl) && p.ttl !== c.ttl) { c.ttl = p.ttl; this.note(c, { ttl: p.ttl, me: false }); }
    if (p.k === 'pic' && (p.img === null || F.okPic(p.img))) c.pic = p.img;
    if (p.k === 'dlv') for (const x of c.msgs) if (x.me && ids.includes(x.id) && x.st !== 'read') x.st = 'dlv';
    if (p.k === 'read') for (const x of c.msgs) if (x.me && ids.includes(x.id)) x.st = 'read';
    return null;
  }

  // Text, Datei oder Standort prüfen und in eine Nachricht umwandeln
  content(p, ts) {
    const file = p.k === 'file' && F.parseFile(p.file), loc = p.k === 'loc' && parseLoc(p.loc);
    const isText = p.k === 'text' && typeof p.text === 'string' && p.text.length <= MAX_TEXT;
    if (!(isText || file || loc) || typeof p.id !== 'string' || p.id.length > 64) return null;
    return { id: p.id, me: false, text: isText ? p.text : '', ...(loc && { loc }), ...(file && { file: { ...file, lid: uid() } }),
      ts: Math.min(ts || Date.now(), Date.now()), ttl: this.okTtl(p.ttl), exp: 0, new: true };
  }

  // Beim Ansehen: Ablaufzeit starten, optional Lesebestätigung senden.
  async markRead(c) {
    if (!c.msgs.some((m) => m.new) && !c.unread) return;
    await this.run(() => {
      const fresh = c.msgs.filter((m) => m.new);
      for (const m of fresh) { delete m.new; if (m.ttl) m.exp = Date.now() + m.ttl; }
      c.unread = 0;
      if (fresh.length && c.accepted && this.d.settings.readReceipts) { if (c.group) this.receipts(c, 'read', fresh); else this.queue(c, { k: 'read', ids: fresh.map((m) => m.id) }); }
    });
    this.meet();
  }
  async accept(c) {
    await this.run(() => {
      c.accepted = true;
      if (c.group) {
        this.receipts(c, 'dlv', c.msgs);
        if (this.d.settings.readReceipts) this.receipts(c, 'read', c.msgs.filter((m) => !m.new));
        return;
      }
      const ids = c.msgs.filter((m) => !m.me && !m.sys).map((m) => m.id);
      if (ids.length) this.queue(c, { k: 'dlv', ids });
      const seen = c.msgs.filter((m) => ids.includes(m.id) && !m.new).map((m) => m.id);
      if (seen.length && this.d.settings.readReceipts) this.queue(c, { k: 'read', ids: seen });
      this.syncPic(c);
    });
    this.meet();
  }
  sweep() {
    if (this.dead) return;
    const now = Date.now(), old = (m) => m.exp && m.exp <= now;
    if (Object.values(this.d.contacts).some((c) => c.msgs.some(old))) {
      this.run(() => { for (const c of Object.values(this.d.contacts)) c.msgs = c.msgs.filter((m) => !old(m)); }).then(() => this.dead || this.gc());
    }
  }
  async stop() {
    this.dead = true;
    clearInterval(this.sweeper); clearTimeout(this.timer);
    this.ws?.close();
    await this.chain;
    this.vault.forget();
  }
}
Object.assign(Core.prototype, Groups);
export { Vault };
