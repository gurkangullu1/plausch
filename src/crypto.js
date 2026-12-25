// Ende-zu-Ende-Verschlüsselung nach den öffentlichen Signal-Spezifikationen:
// X3DH (Schlüsselaustausch) + Double Ratchet (neuer Schlüssel je Nachricht).
// Die Primitive stammen aus den noble-Bibliotheken; hier steht nur das Protokoll.
import { x25519, ed25519 } from '@noble/curves/ed25519.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { hmac } from '@noble/hashes/hmac.js';
import { sha256, sha512 } from '@noble/hashes/sha2.js';
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';

const MAX_SKIP = 1000;
const MAX_STORED_SKIPPED = 2000;
const PAD = 160;

export const utf8 = (s) => new TextEncoder().encode(s);
export const random = (n) => crypto.getRandomValues(new Uint8Array(n));
export const b64 = (u) => {
  let s = '';
  for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode(...u.subarray(i, i + 8192));
  return btoa(s);
};
export const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const concat = (...a) => {
  const out = new Uint8Array(a.reduce((n, x) => n + x.length, 0));
  let o = 0;
  for (const x of a) { out.set(x, o); o += x.length; }
  return out;
};

export function seal(key, plain, ad) {
  const nonce = random(24);
  return b64(concat(nonce, xchacha20poly1305(key, nonce, ad).encrypt(plain)));
}
export function open(key, boxed, ad) {
  const raw = unb64(boxed);
  return xchacha20poly1305(key, raw.subarray(0, 24), ad).decrypt(raw.subarray(24));
}

const dhPair = () => {
  const sec = x25519.utils.randomSecretKey();
  return { sec: b64(sec), pub: b64(x25519.getPublicKey(sec)) };
};
const dh = (sec, pub) => x25519.getSharedSecret(unb64(sec), unb64(pub));
const sign = (sec, label, msg) => b64(ed25519.sign(concat(utf8(label), msg), unb64(sec)));
const verify = (pub, label, msg, sig) => {
  try { return ed25519.verify(unb64(sig), concat(utf8(label), msg), unb64(pub), { zip215: false }); }
  catch { return false; }
};
const L_IK = 'Plausch-Identity-v1|', L_SPK = 'Plausch-SignedPreKey-v1|';

// ---------- Schlüssel ----------
export function createSignedPreKey(keys) {
  const id = b64(random(9)), p = dhPair();
  return { id, ...p, sig: sign(keys.edSec, L_SPK + id + '|', unb64(p.pub)), ts: Date.now() };
}
export function createOneTimeKeys(n) {
  return Array.from({ length: n }, () => ({ id: b64(random(9)), ...dhPair() }));
}
export function createKeys() {
  const edSec = ed25519.utils.randomSecretKey(), ik = dhPair();
  const keys = { edSec: b64(edSec), ed: b64(ed25519.getPublicKey(edSec)), ikSec: ik.sec, ik: ik.pub };
  keys.ikSig = sign(keys.edSec, L_IK, unb64(keys.ik));
  keys.spks = [createSignedPreKey(keys)];
  keys.opks = createOneTimeKeys(50);
  return keys;
}
export const pubOnly = ({ id, pub, sig }) => (sig ? { id, pub, sig } : { id, pub });
export const signAuth = (keys, host, name, nonce) =>
  sign(keys.edSec, 'Plausch-Auth-v1|', utf8(`${host}|${name}|${nonce}`));

// ---------- Sitzungsaufbau (X3DH) ----------
const deriveSecret = (parts) =>
  hkdf(sha256, concat(new Uint8Array(32).fill(255), ...parts), new Uint8Array(32), utf8('Plausch-X3DH-v1'), 32);
const adOf = (a, b) => JSON.stringify([a.ed, a.ik, b.ed, b.ik]);

export function startSession(keys, bundle) {
  if (!verify(bundle.ed, L_IK, unb64(bundle.ik), bundle.ikSig)) throw new Error('bad-identity');
  if (!verify(bundle.ed, L_SPK + bundle.spk.id + '|', unb64(bundle.spk.pub), bundle.spk.sig)) throw new Error('bad-prekey');
  const ek = dhPair();
  const parts = [dh(keys.ikSec, bundle.spk.pub), dh(ek.sec, bundle.ik), dh(ek.sec, bundle.spk.pub)];
  if (bundle.opk) parts.push(dh(ek.sec, bundle.opk.pub));
  const s = {
    sid: ek.pub, ad: adOf(keys, bundle),
    rk: b64(deriveSecret(parts)), own: dhPair(), peer: bundle.spk.pub,
    cks: null, ckr: null, ns: 0, nr: 0, pn: 0, skipped: {},
    init: { ed: keys.ed, ik: keys.ik, sig: keys.ikSig, spk: bundle.spk.id, opk: bundle.opk?.id ?? null },
  };
  [s.rk, s.cks] = kdfRoot(s.rk, dh(s.own.sec, s.peer));
  return s;
}

// Gegenstück beim Empfänger. Ändert `keys` nicht: der Einmalschlüssel wird erst
// nach erfolgreichem Entschlüsseln gelöscht.
export function acceptSession(keys, msg) {
  const i = msg.init;
  if (!verify(i.ed, L_IK, unb64(i.ik), i.sig)) throw new Error('bad-identity');
  const spk = keys.spks.find((k) => k.id === i.spk);
  const opk = i.opk ? keys.opks.find((k) => k.id === i.opk) : null;
  if (!spk || (i.opk && !opk)) throw new Error('unknown-prekey');
  const parts = [dh(spk.sec, i.ik), dh(keys.ikSec, msg.sid), dh(spk.sec, msg.sid)];
  if (opk) parts.push(dh(opk.sec, msg.sid));
  return {
    sid: msg.sid, ad: adOf(i, keys),
    rk: b64(deriveSecret(parts)), own: { sec: spk.sec, pub: spk.pub }, peer: null,
    cks: null, ckr: null, ns: 0, nr: 0, pn: 0, skipped: {}, init: null,
  };
}

// ---------- Double Ratchet ----------
function kdfRoot(rk, secret) {
  const o = hkdf(sha256, secret, unb64(rk), utf8('Plausch-Ratchet-v1'), 64);
  return [b64(o.subarray(0, 32)), b64(o.subarray(32))];
}
function kdfChain(ck) {
  const k = unb64(ck);
  return [b64(hmac(sha256, k, Uint8Array.of(2))), b64(hmac(sha256, k, Uint8Array.of(1)))];
}
const headerAd = (s, from, to, m) => utf8(JSON.stringify([1, s.ad, from, to, m.sid, m.dh, m.pn, m.n]));

function pad(u) { // verschleiert die genaue Textlänge
  const out = new Uint8Array(Math.ceil((u.length + 1) / PAD) * PAD);
  out.set(u); out[u.length] = 0x80;
  return out;
}
function unpad(u) {
  let i = u.length - 1;
  while (i >= 0 && u[i] === 0) i--;
  if (u[i] !== 0x80) throw new Error('bad-padding');
  return u.subarray(0, i);
}

export function encrypt(s, from, to, payload) {
  const [ck, mk] = kdfChain(s.cks);
  const m = { v: 1, sid: s.sid, dh: s.own.pub, pn: s.pn, n: s.ns };
  m.ct = seal(unb64(mk), pad(utf8(JSON.stringify(payload))), headerAd(s, from, to, m));
  if (s.init) m.init = s.init;
  s.cks = ck; s.ns++;
  return m;
}

function skipTo(s, until) {
  if (until - s.nr > MAX_SKIP) throw new Error('too-many-skipped');
  while (s.ckr && s.nr < until) {
    const [ck, mk] = kdfChain(s.ckr);
    s.skipped[`${s.peer}:${s.nr}`] = mk;
    s.ckr = ck; s.nr++;
  }
  const all = Object.keys(s.skipped);
  for (const k of all.slice(0, Math.max(0, all.length - MAX_STORED_SKIPPED))) delete s.skipped[k];
}

// Liefert { session, payload }. Die übergebene Sitzung bleibt unverändert, damit
// gefälschte Nachrichten den Zustand nicht beschädigen können.
export function decrypt(old, from, to, m) {
  if (m.v !== 1 || !Number.isSafeInteger(m.n) || m.n < 0 || !Number.isSafeInteger(m.pn) || m.pn < 0) throw new Error('bad-header');
  const s = structuredClone(old);
  const slot = `${m.dh}:${m.n}`;
  let mk = Object.hasOwn(s.skipped, slot) ? s.skipped[slot] : null;
  if (mk) delete s.skipped[slot];
  else {
    if (m.dh !== s.peer) {
      skipTo(s, m.pn);
      s.pn = s.ns; s.ns = 0; s.nr = 0; s.peer = m.dh;
      [s.rk, s.ckr] = kdfRoot(s.rk, dh(s.own.sec, s.peer));
      s.own = dhPair();
      [s.rk, s.cks] = kdfRoot(s.rk, dh(s.own.sec, s.peer));
    }
    if (m.n < s.nr) throw new Error('duplicate');
    skipTo(s, m.n);
    [s.ckr, mk] = kdfChain(s.ckr);
    s.nr++;
  }
  const plain = unpad(open(unb64(mk), m.ct, headerAd(s, from, to, m)));
  s.init = null; // Gegenseite hat die Sitzung nachweislich
  return { session: s, payload: JSON.parse(new TextDecoder().decode(plain)) };
}

// ---------- Sicherheitsnummer ----------
function fingerprint(name, ed, ik) {
  const id = concat(utf8(`Plausch-Fingerprint-v1|${name}|`), unb64(ed), unb64(ik));
  let h = sha512(id);
  for (let i = 0; i < 5200; i++) h = sha512(concat(h, id));
  let out = '';
  for (let i = 0; i < 6; i++) {
    let n = 0;
    for (const b of h.subarray(i * 5, i * 5 + 5)) n = n * 256 + b;
    out += String(n % 100000).padStart(5, '0');
  }
  return out;
}
export function safetyNumber(a, b) {
  return [fingerprint(a.name, a.ed, a.ik), fingerprint(b.name, b.ed, b.ik)].sort().join('').match(/.{5}/g);
}
