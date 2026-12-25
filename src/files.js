// Dateien: in 1-MiB-Stücken mit AES-256-GCM verschlüsselt, eigener Zufallsschlüssel je Datei.
// Der Nonce enthält Position und Ende-Kennzeichen: Vertauschen und Abschneiden fällt auf.
import { b64, unb64, random } from './crypto.js';

export const CHUNK = 1024 * 1024;
export const MAX_FILE = 200 * CHUNK;
export const chunksOf = (size) => Math.ceil(size / CHUNK);
export const sealedSize = (size) => size + 16 * chunksOf(size);
export const newKey = () => b64(random(32));

const load = (key, use) => crypto.subtle.importKey('raw', unb64(key), 'AES-GCM', false, [use]);
function alg(i, size) {
  const iv = new Uint8Array(12), v = new DataView(iv.buffer);
  v.setUint8(0, i === chunksOf(size) - 1 ? 1 : 0); v.setUint32(8, i);
  return { name: 'AES-GCM', iv };
}
export async function sealer(key, size) { const k = await load(key, 'encrypt'); return (i, data) => crypto.subtle.encrypt(alg(i, size), k, data); }
export async function opener(key, size) {
  const k = await load(key, 'decrypt');
  return async (i, data) => {
    const out = await crypto.subtle.decrypt(alg(i, size), k, data);
    if (out.byteLength !== Math.min(CHUNK, size - i * CHUNK)) throw new Error('bad-size');
    return out;
  };
}

// Nur harmlose Medienarten werden angezeigt, alles andere ist ein reiner Download.
const SAFE = /^(image\/(jpeg|png|webp|gif)|video\/(mp4|webm|quicktime)|audio\/(mpeg|mp4|aac|ogg|webm|wav|x-m4a))$/;
export const safeMime = (m) => { m = String(m).split(';')[0].toLowerCase(); return SAFE.test(m) ? m : 'application/octet-stream'; };
export const kind = (m) => (m.startsWith('application') ? 'file' : m.split('/')[0]);
const cleanName = (n) => n.replace(/[\p{Cc}\p{Cf}/\\]/gu, '').trim().slice(-120) || 'Datei';
const dim = (n) => (Number.isSafeInteger(n) && n > 0 && n < 20000 ? n : 0);

export function parseFile(f) {
  if (!f || !/^[0-9a-f]{64}$/.test(f.srv) || typeof f.key !== 'string' || typeof f.name !== 'string') return null;
  if (!Number.isSafeInteger(f.size) || f.size < 1 || f.size > MAX_FILE) return null;
  try { if (unb64(f.key).length !== 32) return null; } catch { return null; }
  return { srv: f.srv, key: f.key, name: cleanName(f.name), mime: safeMime(f.mime), size: f.size, w: dim(f.w), h: dim(f.h) };
}

// ---------- Vorbereiten: Aufnahmeort und Kameradaten entfernen ----------
async function cleanPhoto(file) {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, 2048 / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(bmp.width * scale)); c.height = Math.max(1, Math.round(bmp.height * scale));
  const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close();
  const blob = await new Promise((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error('encode'))), 'image/jpeg', 0.85));
  return { blob, mime: 'image/jpeg', name: `${file.name.replace(/\.[^.]*$/, '') || 'Foto'}.jpg`, w: c.width, h: c.height };
}

// Profilbild: quadratischer Ausschnitt, klein genug für eine normale verschlüsselte Nachricht.
export const MAX_PIC = 28_000;
export const okPic = (s) => typeof s === 'string' && s.length <= MAX_PIC && s.startsWith('/9j/') && /^[A-Za-z0-9+/]+={0,2}$/.test(s);
export async function profilePic(file) {
  const bmp = await createImageBitmap(file), side = Math.min(bmp.width, bmp.height);
  const c = document.createElement('canvas'); c.width = c.height = 256;
  const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, 256, 256); g.imageSmoothingQuality = 'high';
  g.drawImage(bmp, (bmp.width - side) / 2, (bmp.height - side) / 2, side, side, 0, 0, 256, 256);
  bmp.close();
  for (const q of [0.85, 0.7, 0.5, 0.3, 0.1]) { const s = c.toDataURL('image/jpeg', q).split(',')[1]; if (okPic(s)) return s; }
  throw new Error('encode');
}

// MP4/MOV: Metadaten-Boxen (dort steht der Ort) werden geleert. Größe und Aufbau bleiben gleich.
const DROP = new Set(['udta', 'meta', 'uuid']), INTO = new Set(['moov', 'trak', 'moof', 'traf']);
function scrub(u8, from, to) {
  const v = new DataView(u8.buffer, u8.byteOffset);
  for (let p = from; p + 8 <= to;) {
    let size = v.getUint32(p), head = 8;
    const type = String.fromCharCode(...u8.subarray(p + 4, p + 8));
    if (size === 1 && p + 16 <= to) { size = Number(v.getBigUint64(p + 8)); head = 16; } else if (size === 0) size = to - p;
    if (size < head || p + size > to) throw new Error('bad-video');
    if (DROP.has(type)) { u8.set([0x66, 0x72, 0x65, 0x65], p + 4); u8.fill(0, p + head, p + size); } // "free"
    else if (INTO.has(type)) scrub(u8, p + head, p + size);
    p += size;
  }
}
export async function cleanVideo(file) {
  const parts = [];
  for (let p = 0; p < file.size;) {
    const head = new Uint8Array(await file.slice(p, p + 16).arrayBuffer()), v = new DataView(head.buffer);
    if (head.length < 8) throw new Error('bad-video');
    let size = v.getUint32(0);
    const type = String.fromCharCode(...head.subarray(4, 8));
    if (p === 0 && !['ftyp', 'wide', 'moov', 'mdat', 'free', 'skip'].includes(type)) throw new Error('bad-video');
    if (size === 1 && head.length === 16) size = Number(v.getBigUint64(8)); else if (size === 0) size = file.size - p;
    if (size < 8 || p + size > file.size) throw new Error('bad-video');
    if (DROP.has(type) || INTO.has(type)) {
      const box = new Uint8Array(await file.slice(p, p + size).arrayBuffer());
      scrub(box, 0, box.length); parts.push(box);
    } else parts.push(file.slice(p, p + size));
    p += size;
  }
  return new Blob(parts, { type: file.type });
}

// `clean: false` heißt: Metadaten konnten nicht entfernt werden, bitte nachfragen.
export async function prepare(file) {
  const mime = safeMime(file.type), plain = { blob: file, name: file.name, mime, clean: true };
  const isImage = file.type.startsWith('image/') || /\.(jpe?g|png|webp|hei[cf]|avif)$/i.test(file.name);
  if (isImage && mime !== 'image/gif' && file.type !== 'image/svg+xml') {
    try { return { ...await cleanPhoto(file), clean: true }; } catch { return { ...plain, mime: 'application/octet-stream', clean: false }; }
  }
  if (file.type.startsWith('video/') && mime !== 'video/webm') {
    try { return { ...plain, blob: await cleanVideo(file) }; } catch { return { ...plain, clean: false }; }
  }
  return plain;
}
