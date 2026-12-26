// Gruppen ohne Zutun des Servers: Jede Gruppennachricht geht einzeln verschlüsselt an jedes
// Mitglied. Eine Gruppe liegt wie ein Chat in `contacts`, ihr Schlüssel beginnt mit "#".
import * as C from './crypto.js';
export const MAX_MEMBERS = 30;
const NAME = /^[a-z0-9_]{3,20}$/, GID = /^[0-9a-f-]{36}$/;
export const keyOf = (gid) => `#${gid}`;
export const cleanTitle = (t) => (typeof t === 'string' ? t.replace(/[\p{Cc}\p{Cf}]/gu, '').trim().slice(0, 40) : '');
const okState = (p) => cleanTitle(p.title) && Number.isSafeInteger(p.rev) && p.rev > 0 && Array.isArray(p.members)
  && p.members.length <= MAX_MEMBERS && new Set(p.members).size === p.members.length && p.members.every((n) => typeof n === 'string' && NAME.test(n));

export const Groups = {
  others(g) { return g.members.filter((n) => n !== this.d.name); },
  // An alle (oder `to`) senden. Wer noch keine Sitzung hat, kommt in die Warteliste.
  cast(g, p, msgId = null, to = this.others(g)) {
    const payload = { k: 'g', g: g.name.slice(1), p };
    for (const n of to) {
      const c = Object.hasOwn(this.d.contacts, n) ? this.d.contacts[n] : null;
      if (c?.sessions.length) this.queue(c, payload, msgId, g.name);
      else (this.d.later ??= []).push({ to: n, payload, msgId, chat: g.name });
    }
  },
  // Mit Mitgliedern, denen man noch nie geschrieben hat, erst Schlüssel austauschen.
  async meet() {
    if (this.meeting) return;
    this.meeting = true;
    try {
      while (!this.dead && this.online && this.d.later?.length) {
        const n = this.d.later[0].to;
        const known = () => (Object.hasOwn(this.d.contacts, n) ? this.d.contacts[n] : null);
        const r = known() ? { ok: true } : await this.ask('bundle', { name: n });
        if (this.dead || r.err === 'offline') break;
        if (r.err === 'slow' || r.err === 'server') { setTimeout(() => this.dead || this.meet(), 30_000); break; }
        await this.run(() => {
          let c = known();
          if (!c && r.ok) {
            try {
              const s = C.startSession(this.d.keys, r.bundle);
              c = this.contact(n, r.bundle, false);
              Object.assign(c, { sessions: [s], seen: [s.sid], hidden: true, ttl: 0 });
            } catch { /* ungültige Schlüssel: nicht zustellen */ }
          }
          const mine = this.d.later.filter((x) => x.to === n);
          this.d.later = this.d.later.filter((x) => x.to !== n);
          for (const x of mine) if (c) this.queue(c, x.payload, x.msgId, x.chat); else this.undelivered(x, r.err);
        });
      }
    } finally { this.meeting = false; }
    this.flush();
  },
  undelivered({ to, msgId, chat }, err) {
    const g = this.d.contacts[chat];
    if (!g) return;
    if (err === 'nouser' && g.members.includes(to)) this.drop(g, to, `${to} hat kein Konto mehr.`);
    const m = msgId && g.msgs.find((x) => x.id === msgId);
    if (m?.due) { m.due = m.due.filter((n) => n !== to); m.missed = true; this.tally(m); }
  },
  tally(m) {
    const all = (a) => m.due.length > 0 && m.due.every((n) => a.includes(n));
    m.st = !m.due.length ? (m.missed ? 'fail' : 'sent') : all(m.seen) ? 'read' : all([...m.got, ...m.seen]) ? 'dlv' : 'sent';
  },
  drop(g, name, text) {
    g.members = g.members.filter((n) => n !== name);
    if (g.admin === name) g.admin = g.members[0]; // auf allen Geräten dieselbe Reihenfolge
    for (const m of g.msgs) if (m.due?.includes(name) && !['up', 'fail'].includes(m.st)) { m.due = m.due.filter((n) => n !== name); if (m.due.length) this.tally(m); }
    this.note(g, { text });
  },
  state(g) { return { k: 'state', title: g.title, members: g.members, rev: g.rev, ttl: g.ttl }; },

  async createGroup(title, names) {
    const key = keyOf(crypto.randomUUID());
    await this.run(() => {
      const g = this.d.contacts[key] = this.blankGroup(key, { title: cleanTitle(title), members: [this.d.name, ...names], rev: 1 }, this.d.name, true);
      this.note(g, { text: 'Du hast die Gruppe erstellt.' });
      this.cast(g, this.state(g));
    });
    this.meet();
    return key;
  },
  blankGroup(key, p, admin, accepted) {
    return { name: key, group: true, title: cleanTitle(p.title), members: p.members, admin, rev: p.rev, accepted, verified: false, blocked: false, hidden: false,
      sessions: [], seen: [], msgs: [], unread: 0, ttl: 0, at: Date.now() };
  },
  async editGroup(g, { title = g.title, members = g.members }) {
    await this.run(() => {
      const everyone = [...new Set([...this.others(g), ...members])].filter((n) => n !== this.d.name);
      this.describe(g, title, members, 'Du hast');
      g.title = cleanTitle(title); g.members = members; g.rev++;
      this.cast(g, this.state(g), null, everyone);
    });
    this.meet();
  },
  describe(g, title, members, who) {
    const plus = members.filter((n) => !g.members.includes(n)), minus = g.members.filter((n) => !members.includes(n));
    const say = (n) => (n === this.d.name ? 'dich' : n);
    if (plus.length) this.note(g, { text: `${who} ${plus.map(say).join(', ')} hinzugefügt.` });
    if (minus.length) this.note(g, { text: `${who} ${minus.map(say).join(', ')} entfernt.` });
    if (cleanTitle(title) !== g.title) this.note(g, { text: `${who} die Gruppe in „${cleanTitle(title)}“ umbenannt.` });
    for (const n of minus) for (const m of g.msgs) if (m.due?.includes(n) && !['up', 'fail'].includes(m.st)) { m.due = m.due.filter((x) => x !== n); if (m.due.length) this.tally(m); }
  },
  async leaveGroup(g) {
    await this.run(() => {
      if (!g.left) this.cast(g, { k: 'leave' });
      delete this.d.contacts[g.name];
    });
    this.meet(); this.gc();
  },

  // Eingang. `c` ist die Person, von der die Nachricht nachweislich stammt.
  openGroup(c, gid, p, ts) {
    if (typeof gid !== 'string' || !GID.test(gid) || !p || typeof p !== 'object') return null;
    const key = keyOf(gid), from = c.name, me = this.d.name;
    let g = Object.hasOwn(this.d.contacts, key) ? this.d.contacts[key] : null;
    if (p.k === 'state') {
      if (!okState(p)) return null;
      if (!g) {
        if (!p.members.includes(from) || !p.members.includes(me)) return null;
        g = this.d.contacts[key] = this.blankGroup(key, p, from, c.accepted);
        g.ttl = this.okTtl(p.ttl);
        this.note(g, { text: `${from} hat dich zur Gruppe hinzugefügt.` });
        this.replay(gid);
        return g;
      }
      if (from !== g.admin || p.rev <= g.rev) return null;
      this.describe(g, p.title, p.members, `${from} hat`);
      Object.assign(g, { title: cleanTitle(p.title), members: p.members, rev: p.rev, left: !p.members.includes(me), ttl: this.okTtl(p.ttl) });
      this.replay(gid);
      return null;
    }
    if (g?.left) return null;
    if (!g || !g.members.includes(from)) { // kam vor der Einladung an: kurz aufheben
      this.d.limbo = [...(this.d.limbo ?? []), { from, gid, p, ts }].slice(-100);
      return null;
    }
    const m = this.content(p, ts);
    if (m) {
      if (m.file) m.file.keep = true; // auf dem Server lassen, die anderen brauchen sie noch
      g.msgs.push({ ...m, from }); g.unread++; g.at = Date.now();
      if (g.accepted) this.cast(g, { k: 'dlv', ids: [m.id] }, null, [from]);
      return g;
    }
    if (p.k === 'ttl' && this.okTtl(p.ttl) === p.ttl && p.ttl !== g.ttl) { g.ttl = p.ttl; this.note(g, { ttl: p.ttl, me: false, who: from }); }
    if (p.k === 'leave') this.drop(g, from, `${from} hat die Gruppe verlassen.`);
    if ((p.k === 'dlv' || p.k === 'read') && Array.isArray(p.ids)) {
      for (const x of g.msgs) if (x.me && x.due?.includes(from) && p.ids.includes(x.id)) {
        const list = p.k === 'dlv' ? x.got : x.seen;
        if (!list.includes(from)) list.push(from);
        this.tally(x);
      }
    }
    return null;
  },
  replay(gid) {
    const all = (this.d.limbo ?? []).filter((x) => x.gid === gid);
    this.d.limbo = (this.d.limbo ?? []).filter((x) => x.gid !== gid);
    for (const x of all) { const c = this.d.contacts[x.from]; if (c && !c.blocked) this.openGroup(c, gid, x.p, x.ts); }
  },
  // Empfangs- und Lesebestätigungen gehen nur an die Person, die geschrieben hat.
  receipts(g, k, msgs) {
    const by = {};
    for (const m of msgs) if (m.from) (by[m.from] ??= []).push(m.id);
    for (const [n, ids] of Object.entries(by)) this.cast(g, { k, ids }, null, [n]);
  },
};
