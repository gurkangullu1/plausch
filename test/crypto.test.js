import test from 'node:test';
import assert from 'node:assert/strict';
import * as C from '../src/crypto.js';

const bundle = (k, i = 0) => ({ ed: k.ed, ik: k.ik, ikSig: k.ikSig, spk: C.pubOnly(k.spks[0]), opk: i === null ? null : C.pubOnly(k.opks[i]) });
function pair(opk = 0) {
  const A = C.createKeys(), B = C.createKeys();
  const a = C.startSession(A, bundle(B, opk));
  const first = C.encrypt(a, 'anna', 'ben', { x: 'hallo' });
  const r = C.decrypt(C.acceptSession(B, first), 'anna', 'ben', first);
  assert.equal(r.payload.x, 'hallo');
  return { A, B, a, b: r.session, first };
}

test('Hin und her, viele Runden, mit und ohne Einmalschlüssel', () => {
  for (const opk of [0, null]) {
    let { a, b } = pair(opk);
    for (let i = 0; i < 20; i++) {
      let m = C.encrypt(b, 'ben', 'anna', { i }), r = C.decrypt(a, 'ben', 'anna', m); a = r.session; assert.equal(r.payload.i, i);
      m = C.encrypt(a, 'anna', 'ben', { i }); r = C.decrypt(b, 'anna', 'ben', m); b = r.session; assert.equal(r.payload.i, i);
    }
    assert.equal(a.init, null);
  }
});
test('Vertauschte Reihenfolge, auch über Schlüsselwechsel hinweg', () => {
  let { a, b } = pair();
  const late = [1, 2, 3].map((i) => C.encrypt(a, 'anna', 'ben', { i }));
  let m = C.encrypt(b, 'ben', 'anna', {}); a = C.decrypt(a, 'ben', 'anna', m).session;
  m = C.encrypt(a, 'anna', 'ben', { i: 4 }); let r = C.decrypt(b, 'anna', 'ben', m); b = r.session;
  for (const x of late.reverse()) { r = C.decrypt(b, 'anna', 'ben', x); b = r.session; }
  assert.equal(r.payload.i, 1); assert.deepEqual(b.skipped, {});
});
test('Manipulation, falscher Absender und Wiederholung scheitern, ohne den Zustand zu ändern', () => {
  const { a, b } = pair(), m = C.encrypt(a, 'anna', 'ben', { ok: 1 }), before = structuredClone(b);
  const raw = C.unb64(m.ct); raw[30] ^= 1;
  assert.throws(() => C.decrypt(b, 'anna', 'ben', { ...m, ct: C.b64(raw) }));
  assert.throws(() => C.decrypt(b, 'eva', 'ben', m));
  assert.throws(() => C.decrypt(b, 'anna', 'ben', { ...m, n: 5 }));
  assert.throws(() => C.decrypt(b, 'anna', 'ben', { ...m, n: 1e9 }));
  assert.deepEqual(b, before);
  const { session } = C.decrypt(b, 'anna', 'ben', m);
  assert.throws(() => C.decrypt(session, 'anna', 'ben', m));
});
test('Gefälschte Schlüsselpakete werden abgelehnt', () => {
  const A = C.createKeys(), B = C.createKeys(), E = C.createKeys();
  assert.throws(() => C.startSession(A, { ...bundle(B), spk: C.pubOnly(E.spks[0]) }), /bad-prekey/);
  assert.throws(() => C.startSession(A, { ...bundle(B), ik: E.ik }), /bad-identity/);
});
test('Länge wird verschleiert; Sicherheitsnummer ist beidseitig gleich', () => {
  const { A, B, a } = pair();
  assert.equal(C.encrypt(a, 'anna', 'ben', { t: 'ja' }).ct.length, C.encrypt(a, 'anna', 'ben', { t: 'vielleicht morgen' }).ct.length);
  const x = { name: 'anna', ...A }, y = { name: 'ben', ...B };
  assert.deepEqual(C.safetyNumber(x, y), C.safetyNumber(y, x));
  assert.equal(C.safetyNumber(x, y).length, 12);
  assert.notDeepEqual(C.safetyNumber(x, y), C.safetyNumber(x, { ...y, ik: A.ik }));
});
