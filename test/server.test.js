import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import WebSocket from 'ws';
import { createServer } from '../server.js';
import * as C from '../src/crypto.js';

async function setup(t, opt) {
  const s = createServer(opt); await new Promise((r) => s.listen(0, '127.0.0.1', r));
  t.after(() => s.stop());
  return { s, host: `127.0.0.1:${s.address().port}` };
}
async function client(host, origin = `http://${host}`) {
  const ws = new WebSocket(`ws://${host}/ws`, { origin }), wait = new Map(), msgs = []; let rid = 0, hello;
  const ready = new Promise((r, no) => { hello = r; ws.on('error', no); });
  ws.on('message', (d) => { const m = JSON.parse(d); if (m.t === 'hello') hello(m.nonce); else if (m.t === 'res') wait.get(m.rid)(m); else msgs.push(m); });
  const nonce = await ready;
  return { ws, nonce, msgs, ask: (t, b = {}) => new Promise((r) => { wait.set(++rid, r); ws.send(JSON.stringify({ ...b, t, rid })); }) };
}
const reg = (c, host, name, k, invite) => c.ask('register', { name, invite, ed: k.ed, ik: k.ik, ikSig: k.ikSig, spk: C.pubOnly(k.spks[0]), opks: k.opks.map(C.pubOnly), sig: C.signAuth(k, host, name, c.nonce) });
const tick = () => new Promise((r) => setTimeout(r, 50));

test('Anmeldung nur mit dem richtigen Schlüssel', async (t) => {
  const { host } = await setup(t), k = C.createKeys(), evil = C.createKeys();
  const a = await client(host); assert.ok((await reg(a, host, 'anna', k)).ok);
  assert.equal((await reg(await client(host), host, 'anna', evil)).err, 'taken');
  const b = await client(host);
  assert.equal((await b.ask('auth', { name: 'anna', sig: C.signAuth(evil, host, 'anna', b.nonce) })).err, 'auth');
  assert.equal((await b.ask('auth', { name: 'anna', sig: C.signAuth(k, host, 'anna', a.nonce) })).err, 'auth', 'alte Nonce');
  assert.equal((await b.ask('auth', { name: 'anna', sig: C.signAuth(k, 'boese.example', 'anna', b.nonce) })).err, 'auth', 'fremder Host');
  assert.equal((await b.ask('bundle', { name: 'anna' })).err, 'invalid', 'nicht angemeldet');
  assert.ok((await b.ask('auth', { name: 'anna', sig: C.signAuth(k, host, 'anna', b.nonce) })).ok);
  await assert.rejects(client(host, 'https://boese.example'));
});
test('Briefkasten: zustellen, nicht doppelt, nach Bestätigung gelöscht', async (t) => {
  const { s, host } = await setup(t), ka = C.createKeys(), kb = C.createKeys();
  const a = await client(host), b = await client(host), e = await client(host);
  await reg(a, host, 'anna', ka); await reg(b, host, 'ben', kb); await reg(e, host, 'eva', C.createKeys());
  b.ws.close(); await tick();
  for (let i = 0; i < 2; i++) assert.ok((await a.ask('send', { to: 'ben', cid: 'nachricht-1', body: { x: 1 } })).ok);
  const b2 = await client(host); await b2.ask('auth', { name: 'ben', sig: C.signAuth(kb, host, 'ben', b2.nonce) }); await tick();
  assert.equal(b2.msgs.length, 1); assert.equal(b2.msgs[0].from, 'anna');
  const n = () => s.db.prepare('SELECT count(*) n FROM queue').get().n;
  await e.ask('ack', { seq: b2.msgs[0].seq }); assert.equal(n(), 1, 'Fremde können nichts löschen');
  await b2.ask('ack', { seq: b2.msgs[0].seq }); assert.equal(n(), 0);
});
test('Einmalschlüssel werden nur einmal vergeben, gelöschte Namen bleiben gesperrt', async (t) => {
  const { host } = await setup(t), a = await client(host), b = await client(host);
  await reg(a, host, 'anna', C.createKeys()); await reg(b, host, 'ben', C.createKeys());
  const x = await a.ask('bundle', { name: 'ben' }), y = await a.ask('bundle', { name: 'ben' });
  assert.notEqual(x.bundle.opk.id, y.bundle.opk.id);
  assert.ok((await b.ask('delete')).ok);
  assert.equal((await a.ask('bundle', { name: 'ben' })).err, 'nouser');
  assert.equal((await reg(await client(host), host, 'ben', C.createKeys())).err, 'taken');
});
test('Registrierungen je Adresse begrenzt; nur freigegebene Dateien', async (t) => {
  const { host } = await setup(t, { registerLimit: 1 });
  assert.ok((await reg(await client(host), host, 'anna', C.createKeys())).ok);
  assert.equal((await reg(await client(host), host, 'ben', C.createKeys())).err, 'slow');
  for (const p of ['server.js', '../server.js', 'data/plausch.db', '%2e%2e/server.js']) assert.equal((await fetch(`http://${host}/${p}`)).status, 404);
});
test('Beitritt nur mit Einladungscode', async (t) => {
  const { host } = await setup(t, { inviteCode: 'geheim' });
  for (const x of [undefined, 'falsch']) assert.equal((await reg(await client(host), host, 'anna', C.createKeys(), x)).err, 'invite');
  assert.ok((await reg(await client(host), host, 'anna', C.createKeys(), 'geheim')).ok);
});
test('Push nur, wenn nichts abgeholt wurde, ohne Inhalt und nur an echte Dienste', async (t) => {
  const sent = [];
  const { s, host } = await setup(t, { pushDelay: 20, sendPush: async (...a) => { sent.push(a); if (sent.length === 2) throw Object.assign(new Error(), { statusCode: 410 }); } });
  const a = await client(host), b = await client(host);
  await reg(a, host, 'anna', C.createKeys()); await reg(b, host, 'ben', C.createKeys());
  for (const endpoint of ['http://fcm.googleapis.com/x', 'https://127.0.0.1/x', 'https://evilpush.apple.com/x', 'https://fcm.googleapis.com.evil.example/x', 'https://fcm.googleapis.com:8443/x'])
    assert.equal((await b.ask('push', { sub: { endpoint } })).err, 'invalid', endpoint);
  assert.ok((await b.ask('push', { sub: { endpoint: 'https://web.push.apple.com/abc' } })).ok);
  const send = (cid, quiet) => a.ask('send', { to: 'ben', cid, body: { x: 1 }, quiet });
  await send('quittung-1', true); await tick(); assert.equal(sent.length, 0);
  await send('nachricht-1'); await send('nachricht-2'); await tick(); assert.equal(sent.length, 1, 'gebündelt'); assert.equal(sent[0][1], null);
  await send('nachricht-3'); await b.ask('ack', { seq: 4 }); await tick(); assert.equal(sent.length, 1, 'abgeholt');
  await send('nachricht-4'); await tick(); assert.equal(sent.length, 2);
  assert.equal(s.db.prepare('SELECT count(*) n FROM push').get().n, 0, 'abgemeldetes Gerät entfernt');
});
test('Dateien: hochladen, fortsetzen, holen, löschen, Grenzen', async (t) => {
  const { s, host } = await setup(t, { maxFileMb: 3, maxUserMb: 5 }), a = await client(host), P = 1048592, base = `http://${host}/blob/`;
  await reg(a, host, 'anna', C.createKeys());
  assert.equal((await a.ask('blob', { size: 5 * P })).err, 'toobig');
  const size = P + 100, { id, up } = await a.ask('blob', { size }), data = Buffer.alloc(size, 7);
  const put = (i, body, k = up) => fetch(`${base}${id}/${i}`, { method: 'PUT', headers: { 'X-Upload': k }, body });
  assert.equal((await put(0, data.subarray(0, P), 'f'.repeat(64)).catch(() => ({ status: 403 }))).status, 403);
  assert.equal((await put(0, data.subarray(0, 50))).status, 400);
  assert.equal((await put(0, data.subarray(0, P))).status, 200);
  assert.deepEqual(await (await put(0, data.subarray(0, P))).json(), { next: 1 });
  assert.equal((await fetch(`${base}${id}/0`)).status, 404, 'unfertig nicht abrufbar');
  assert.equal((await put(1, data.subarray(P))).status, 200);
  assert.equal((await put(2, data.subarray(P))).status, 409);
  const got = Buffer.concat(await Promise.all([0, 1].map(async (i) => Buffer.from(await (await fetch(`${base}${id}/${i}`)).arrayBuffer()))));
  assert.ok(got.equals(data));
  assert.equal((await fetch(`${base}${id}/2`)).status, 404); assert.equal((await fetch(`${base}${'0'.repeat(64)}/0`)).status, 404);
  assert.ok((await a.ask('blob', { size: 3 * P })).ok); assert.equal((await a.ask('blob', { size: 3 * P })).err, 'storage');
  assert.equal(readdirSync(s.blobDir).length, 2);
  await fetch(base + id, { method: 'DELETE' }); assert.equal(readdirSync(s.blobDir).length, 1);
  await a.ask('delete'); assert.equal(readdirSync(s.blobDir).length, 0, 'mit dem Konto gelöscht');
});
test('Mitgliederliste nur auf privaten Servern und nur für Angemeldete', async (t) => {
  const { host } = await setup(t, { inviteCode: 'x' }), a = await client(host), b = await client(host);
  assert.equal((await a.ask('members')).err, 'invalid');
  await reg(a, host, 'anna', C.createKeys(), 'x'); await reg(b, host, 'ben', C.createKeys(), 'x'); await tick();
  assert.deepEqual((await a.ask('members')).names, ['anna', 'ben']); assert.ok(a.msgs.some((m) => m.t === 'members'));
  await b.ask('delete'); assert.deepEqual((await a.ask('members')).names, ['anna']);
  const open = await setup(t), c = await client(open.host); await reg(c, open.host, 'cleo', C.createKeys());
  assert.deepEqual((await c.ask('members')).names, []);
});
