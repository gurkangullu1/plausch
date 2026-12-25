import test from 'node:test';
import assert from 'node:assert/strict';
import * as F from '../src/files.js';

test('Stücke: Vertauschen, Abschneiden und Verändern fällt auf', async () => {
  const key = F.newKey(), size = F.CHUNK * 2 + 5, seal = await F.sealer(key, size), open = await F.opener(key, size);
  const parts = await Promise.all([F.CHUNK, F.CHUNK, 5].map((n, i) => seal(i, new Uint8Array(n).fill(i))));
  assert.equal(parts.reduce((n, p) => n + p.byteLength, 0), F.sealedSize(size));
  assert.equal(new Uint8Array(await open(1, parts[1]))[0], 1);
  await assert.rejects(open(0, parts[1]));
  await assert.rejects((await F.opener(key, F.CHUNK * 2))(1, parts[1]), 'abgeschnitten');
  new Uint8Array(parts[2])[0] ^= 1; await assert.rejects(open(2, parts[2]));
});
test('Video: Ort wird entfernt, Rest bleibt an derselben Stelle', async () => {
  const box = (t, ...c) => { const b = Buffer.concat(c.map((x) => Buffer.from(x))), h = Buffer.alloc(8); h.writeUInt32BE(b.length + 8); h.write(t, 4, 'latin1'); return Buffer.concat([h, b]); };
  const src = Buffer.concat([box('ftyp', 'qt  '), box('mdat', 'BILDER'), box('moov', box('mvhd', 'KOPF'), box('trak', box('tkhd', 'SPUR'), box('udta', '+48.1+011.5/')), box('meta', 'ISO6709+48.1'), box('udta', box('\xa9xyz', '+48.1+011.5/')))]);
  const out = Buffer.from(await (await F.cleanVideo(new Blob([src]))).arrayBuffer());
  assert.equal(out.length, src.length); assert.ok(!out.includes('48.1'));
  for (const x of ['BILDER', 'KOPF', 'SPUR']) assert.equal(out.indexOf(x), src.indexOf(x));
  await assert.rejects(F.cleanVideo(new Blob(['kein Video, nur Text'])));
});
test('Profilbild: nur kleine JPEGs', () => {
  assert.ok(F.okPic('/9j/AAAA'));
  for (const x of ['PHN2Zz4=', '/9j/"<', `/9j/${'A'.repeat(30000)}`, 5, undefined]) assert.ok(!F.okPic(x));
});
test('Dateiangaben von Fremden werden geprüft', () => {
  const ok = { srv: 'a'.repeat(64), key: F.newKey(), name: '../../x\u202Efdp.exe', mime: 'text/html', size: 5 };
  const f = F.parseFile(ok); assert.equal(f.mime, 'application/octet-stream'); assert.equal(f.name, '....xfdp.exe');
  assert.equal(F.safeMime('image/svg+xml'), 'application/octet-stream');
  for (const bad of [{ srv: '../etc' }, { key: 'x' }, { size: 0 }, { size: 1e12 }, { name: 3 }]) assert.equal(F.parseFile({ ...ok, ...bad }), null);
});
