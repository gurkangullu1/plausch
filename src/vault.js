// Lokaler Tresor: der komplette App-Zustand liegt nur verschlüsselt in IndexedDB.
import { scryptAsync } from '@noble/hashes/scrypt.js';
import { seal, open, random, b64, unb64, utf8 } from './crypto.js';

const COST = { N: 2 ** 17, r: 8, p: 1 };
const AD_KEY = utf8('Plausch-VaultKey-v1'), AD_DATA = utf8('Plausch-VaultData-v1');

const db = () => new Promise((ok, no) => {
  const r = indexedDB.open('plausch', 2);
  r.onupgradeneeded = (e) => {
    if (e.oldVersion < 1) r.result.createObjectStore('kv');
    if (e.oldVersion < 2) r.result.createObjectStore('files');
  };
  r.onsuccess = () => ok(r.result);
  r.onerror = () => no(r.error);
});
async function tx(mode, fn, store = 'kv') {
  const d = await db();
  try {
    return await new Promise((ok, no) => {
      const t = d.transaction(store, mode, { durability: 'strict' });
      const r = fn(t.objectStore(store));
      t.oncomplete = () => ok(r.result);
      t.onerror = t.onabort = () => no(t.error);
    });
  } finally { d.close(); }
}
const derive = (pw, lock) =>
  scryptAsync(utf8(pw.normalize('NFKC')), unb64(lock.salt), { ...lock.cost, dkLen: 32, maxmem: 2 ** 28 });

async function makeLock(pw, dk) {
  const lock = { salt: b64(random(16)), cost: COST };
  lock.key = seal(await derive(pw, lock), dk, AD_KEY);
  return lock;
}

export const exists = async () => !!(await tx('readonly', (s) => s.get('lock')));
export async function wipe() {
  await tx('readwrite', (s) => s.clear());
  await tx('readwrite', (s) => s.clear(), 'files');
}
// Dateien liegen hier so verschlüsselt, wie sie übertragen werden; ihr Schlüssel steht im Tresor.
const slot = (id, i) => `${id}:${String(i).padStart(6, '0')}`;
export const putPiece = (id, i, data) => tx('readwrite', (s) => s.put(data, slot(id, i)), 'files');
export const getPiece = (id, i) => tx('readonly', (s) => s.get(slot(id, i)), 'files');
export async function keepOnly(ids) {
  const keys = await tx('readonly', (s) => s.getAllKeys(), 'files');
  const old = keys.filter((k) => !ids.has(k.split(':')[0]));
  if (old.length) await tx('readwrite', (s) => { for (const k of old) s.delete(k); return {}; }, 'files');
}

export class Vault {
  constructor(dk, data) { this.dk = dk; this.data = data; }
  static async create(pw, data) {
    const v = new Vault(random(32), data);
    const lock = await makeLock(pw, v.dk);
    await tx('readwrite', (s) => { s.put(lock, 'lock'); return s.put(v.sealed(), 'data'); });
    return v;
  }
  static async unlock(pw) {
    const lock = await tx('readonly', (s) => s.get('lock'));
    const boxed = await tx('readonly', (s) => s.get('data'));
    let dk;
    const key = await derive(pw, lock);
    try { dk = open(key, lock.key, AD_KEY); } catch { return null; }
    return new Vault(dk, JSON.parse(new TextDecoder().decode(open(dk, boxed, AD_DATA))));
  }
  sealed() { return seal(this.dk, utf8(JSON.stringify(this.data)), AD_DATA); }
  save() { const x = this.sealed(); return tx('readwrite', (s) => s.put(x, 'data')); }
  async changePassword(pw) {
    const lock = await makeLock(pw, this.dk);
    await tx('readwrite', (s) => s.put(lock, 'lock'));
  }
  forget() { this.dk.fill(0); this.data = null; }
}
