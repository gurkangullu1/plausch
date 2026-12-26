// Zwei echte Browser schreiben sich über einen echten Server.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { createServer } from '../server.js';
const { chromium } = createRequire(import.meta.url)('playwright');

const shots = process.env.SHOTS; if (shots) mkdirSync(shots, { recursive: true });
const server = createServer({ inviteCode: 'familie & co' }); await new Promise((r) => server.listen(0, r));
const url = `http://localhost:${server.address().port}`, PW = 'ein gutes passwort';
const browser = await chromium.launch(), problems = [];
async function user(name) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 780 }, deviceScaleFactor: 2 }), p = await ctx.newPage();
  p.setDefaultTimeout(15000);
  p.on('pageerror', (e) => problems.push(e.message)); p.on('console', (m) => ['error', 'warning'].includes(m.type()) && problems.push(m.text()));
  await p.goto(`${url}/#einladung=${encodeURIComponent('familie & co')}`);
  if (shots && name === 'anna') await p.waitForTimeout(700), await p.screenshot({ path: `${shots}/1-start.png` });
  await p.getByLabel('Dein Name').fill(name); await p.getByLabel('App-Passwort', { exact: true }).fill(PW); await p.getByLabel('wiederholen').fill(PW);
  await p.getByRole('button', { name: 'Loslegen' }).click(); await p.getByText('Noch keine Chats.').waitFor();
  return p;
}
const say = async (p, t) => { await p.getByRole('textbox', { name: 'Nachricht' }).fill(t); await p.getByRole('button', { name: 'Senden', exact: true }).click(); };
const unlock = async (p) => { await p.getByLabel('App-Passwort').fill(PW); await p.getByRole('button', { name: 'Entsperren' }).click(); await p.getByRole('heading', { name: 'Plausch' }).waitFor(); };
const add = async (p, n) => { await p.getByRole('button', { name: 'Neuer Chat' }).click(); await p.getByLabel('Name der Person').fill(n); await p.getByRole('button', { name: 'Chat öffnen' }).click(); };
const seen = (p, t) => p.locator('.msg', { hasText: t }).waitFor();
const back = (p) => p.getByRole('button', { name: 'Zurück' }).click();
const step = (t) => console.log('✓', t);
try {
  const a = await user('anna'), b = await user('ben');
  await add(a, 'gibtsnicht'); await a.getByText('Diesen Namen gibt es nicht.').waitFor(); await back(a);
  await add(a, 'ben'); await say(a, 'Hallo Ben! <b>Kaffee</b> morgen?');
  await b.getByText('Möchte dir schreiben').click(); await seen(b, '<b>Kaffee</b>'); step('Anfrage kommt an, HTML bleibt Text');
  await b.getByRole('button', { name: 'Annehmen' }).click(); await a.locator('.st.read').waitFor();
  await say(b, 'Gerne, um zehn?'); await seen(a, 'um zehn'); step('Annehmen, Zustellhaken, Antwort');

  // Smileys und Standort
  await a.getByRole('button', { name: 'Smileys' }).click(); await a.getByRole('button', { name: '🥳', exact: true }).click(); if (shots) await a.screenshot({ path: `${shots}/9-smileys.png` });
  await a.getByRole('button', { name: 'Senden', exact: true }).click(); await b.locator('.msg .big', { hasText: '🥳' }).waitFor();
  await a.context().grantPermissions(['geolocation'], { origin: url }); await a.context().setGeolocation({ latitude: 48.137154, longitude: 11.576124, accuracy: 12 });
  await a.getByRole('button', { name: 'Anhängen' }).click(); await a.getByRole('button', { name: 'Standort' }).click(); await a.locator('dialog').getByRole('button', { name: 'Senden' }).click();
  await b.locator('.place').waitFor(); assert.match(await b.locator('.place').getAttribute('href'), /^https:\/\/(maps\.apple|www\.google)\.com\/.*48\.137154,11\.576124/);
  await a.waitForFunction(() => document.querySelectorAll('.st.read').length === 3); if (shots) await a.screenshot({ path: `${shots}/10-haken.png` }); step('Smileys, Standort, blaue Haken');
  // Foto mit eingebautem Aufnahmeort
  const jpg = Buffer.from(await a.evaluate(() => { const c = document.createElement('canvas'); c.width = 900; c.height = 600; const g = c.getContext('2d'); const l = g.createLinearGradient(0, 0, 0, 600); l.addColorStop(0, '#7fb2ff'); l.addColorStop(.6, '#ffe3b0'); g.fillStyle = l; g.fillRect(0, 0, 900, 600); g.fillStyle = '#2f5d50'; g.beginPath(); g.moveTo(0, 600); g.lineTo(300, 260); g.lineTo(520, 470); g.lineTo(680, 330); g.lineTo(900, 600); g.fill(); return c.toDataURL('image/jpeg').split(',')[1]; }), 'base64');
  const exif = Buffer.from('Exif\0\0GPS-48.137-11.575'), seg = Buffer.concat([Buffer.from([0xff, 0xe1, 0, exif.length + 2]), exif]);
  await a.locator('input[type=file]').setInputFiles({ name: 'Berge.jpg', mimeType: 'image/jpeg', buffer: Buffer.concat([jpg.subarray(0, 2), seg, jpg.subarray(2)]) });
  await b.locator('.pic img').click();
  const save = async (p, l) => { const [d] = await Promise.all([p.waitForEvent('download'), l.click()]); return readFileSync(await d.path()); };
  const got = await save(b, b.locator('dialog a')); assert.ok(got.length > 1000 && !got.includes('48.137')); await b.getByRole('button', { name: 'Schließen' }).click();
  step('Foto kommt an, Aufnahmeort entfernt');
  // Profilbild
  await back(a); await a.getByRole('button', { name: 'Einstellungen' }).click();
  await a.getByLabel('Profilbild auswählen').setInputFiles({ name: 'ich.jpg', mimeType: 'image/jpeg', buffer: jpg });
  await a.locator('.me-card img.avatar').waitFor(); if (shots) await a.screenshot({ path: `${shots}/8-profil.png` });
  await b.locator('.title img.avatar').waitFor(); assert.equal(await b.locator('.title img').evaluate((i) => i.decode().then(() => i.naturalWidth)), 256);
  await back(a); await a.locator('.chat').click(); step('Profilbild erscheint beim Gegenüber');
  // Größere Datei, Verbindung bricht beim zweiten Stück ab
  let cut = 0; await a.route('**/blob/*/1', (r) => (cut++ ? r.continue() : r.abort()));
  const big = randomBytes(2.5 * 1024 * 1024);
  await a.locator('input[type=file]').setInputFiles({ name: 'Urlaub.zip', mimeType: 'application/zip', buffer: big });
  await b.getByRole('button', { name: 'Urlaub.zip laden' }).click(); await b.getByRole('button', { name: 'Urlaub.zip öffnen' }).click();
  assert.ok((await save(b, b.getByRole('link', { name: 'Urlaub.zip speichern' }))).equals(big)); assert.ok(cut > 1);
  for (let i = 0; i < 30 && readdirSync(server.blobDir).length; i++) await a.waitForTimeout(100);
  assert.deepEqual(readdirSync(server.blobDir), []); step('Datei nach Verbindungsabbruch vollständig, Server wieder leer');
  // Echtes Video, im Browser aufgenommen
  const webm = Buffer.from(await a.evaluate(async () => { const c = document.createElement('canvas'); c.width = 320; c.height = 180; const g = c.getContext('2d'), r = new MediaRecorder(c.captureStream(20), { mimeType: 'video/webm' }), x = []; r.ondataavailable = (e) => x.push(e.data); r.start(); for (let i = 0; i < 12; i++) { g.fillStyle = `hsl(${i * 30} 80% 60%)`; g.fillRect(0, 0, 320, 180); await new Promise((f) => setTimeout(f, 50)); } await new Promise((f) => { r.onstop = f; r.stop(); }); return btoa(String.fromCharCode(...new Uint8Array(await new Blob(x).arrayBuffer()))); }), 'base64');
  await a.locator('input[type=file]').setInputFiles({ name: 'clip.webm', mimeType: 'video/webm', buffer: webm });
  await b.getByRole('button', { name: 'Video laden' }).click(); await b.getByRole('button', { name: 'Video öffnen' }).click();
  const vid = b.locator('video'); await b.waitForFunction(() => document.querySelector('video')?.videoWidth === 320);
  await vid.evaluate((v) => { v.dataset.same = '1'; }); await say(a, 'Schau mal!'); await seen(b, 'Schau mal');
  assert.equal(await vid.getAttribute('data-same'), '1'); step('Video spielt, neue Nachricht stört es nicht');
  if (shots) { await a.waitForTimeout(300); await b.screenshot({ path: `${shots}/6-medien.png` }); }

  await b.reload(); await b.getByLabel('App-Passwort').fill('falsch falsch'); await b.getByRole('button', { name: 'Entsperren' }).click(); await b.getByText('Falsches Passwort.').waitFor();
  await say(a, 'Perfekt, bis morgen'); await a.locator('.st.sent').waitFor();
  const q = server.db.prepare('SELECT body FROM queue').all(); assert.equal(q.length, 1); assert.ok(!JSON.stringify(q).includes('Perfekt'));
  const raw = await b.evaluate(() => new Promise((ok) => { const r = indexedDB.open('plausch'); r.onsuccess = () => { const g = r.result.transaction('kv').objectStore('kv').getAll(); g.onsuccess = () => { r.result.close(); ok(JSON.stringify(g.result)); }; }; }));
  assert.ok(!raw.includes('anna') && !raw.includes('Kaffee')); step('Server und Gerät speichern nur Verschlüsseltes');
  await unlock(b); await b.locator('.chat', { hasText: 'anna' }).click(); await seen(b, 'bis morgen'); await seen(b, 'Kaffee'); step('Offline-Nachricht nach Entsperren, Verlauf erhalten');

  await a.getByRole('button', { name: 'Sicherheit & Infos' }).click(); await b.getByRole('button', { name: 'Sicherheit & Infos' }).click();
  assert.equal(await a.locator('.numbers').innerText(), await b.locator('.numbers').innerText()); step('Sicherheitsnummern gleich');
  if (shots) await a.screenshot({ path: `${shots}/3-sicherheit.png` });
  await a.getByRole('button', { name: 'stimmt überein' }).click(); await a.getByRole('button', { name: 'aufheben' }).waitFor();
  await a.locator('select').selectOption('3600000'); await back(a); await back(b);
  await b.getByText('anna hat selbstlöschende').waitFor(); await say(b, 'Verschwindet das?'); await seen(a, 'Verschwindet');
  if (shots) { await a.screenshot({ path: `${shots}/2-chat.png` }); }
  for (const p of [a, b]) await p.evaluate(() => { const n = Date.now; Date.now = () => n() + 3700e3; });
  for (const p of [a, b]) await p.locator('.msg', { hasText: 'Verschwindet' }).waitFor({ state: 'detached' });
  step('Selbstlöschung auf beiden Seiten');
  for (const p of [a, b]) { await p.getByLabel('App-Passwort').waitFor(); await p.reload(); await unlock(p); } step('Automatische Sperre');

  if (shots) await b.screenshot({ path: `${shots}/7-liste.png` });
  await a.getByRole('button', { name: 'Einstellungen' }).click(); await a.getByRole('button', { name: 'Bild entfernen' }).click(); await b.locator('.chat span.avatar').waitFor(); step('Profilbild nach Neustart da, Entfernen kommt an');
  const c = await user('cleo'), d = await user('dora');
  await Promise.all([add(c, 'dora'), add(d, 'cleo')]); await Promise.all([say(c, 'von cleo'), say(d, 'von dora')]);
  await seen(d, 'von cleo'); await seen(c, 'von dora');
  for (let i = 0; i < 3; i++) { await say(c, `c${i}`); await seen(d, `c${i}`); await say(d, `d${i}`); await seen(c, `d${i}`); } step('Beide schreiben gleichzeitig zuerst');

  await d.getByRole('button', { name: 'Sicherheit & Infos' }).click(); await d.getByRole('button', { name: 'Blockieren' }).click(); await d.locator('dialog').getByRole('button', { name: 'Blockieren' }).click();
  await d.getByText('Noch keine Chats.').waitFor(); await say(c, 'hörst du mich?'); await c.locator('.st.sent').waitFor(); await d.waitForTimeout(300);
  assert.equal(await d.locator('.chat').count(), 0); step('Blockieren');
  await d.getByRole('button', { name: 'Einstellungen' }).click();
  if (shots) await d.screenshot({ path: `${shots}/4-einstellungen.png` });
  // Der echte Push-Dienst ist im Test nicht erreichbar, daher nur das Abo nachgebildet.
  await d.context().grantPermissions(['notifications'], { origin: url });
  await d.evaluate(() => {
    Notification.requestPermission = async () => 'granted';
    PushManager.prototype.subscribe = async () => ({ toJSON: () => ({ endpoint: 'https://fcm.googleapis.com/fcm/send/test' }) });
  });
  const pushRows = () => server.db.prepare('SELECT count(*) n FROM push').get().n;
  const bell = d.getByLabel('Benachrichtigungen');
  await bell.click(); for (let i = 0; i < 50 && !pushRows(); i++) await d.waitForTimeout(100);
  assert.equal(pushRows(), 1); assert.ok(await bell.isChecked());
  await bell.click(); for (let i = 0; i < 50 && pushRows(); i++) await d.waitForTimeout(100);
  assert.equal(pushRows(), 0); step('Benachrichtigungen an und aus');
  await d.getByText('App-Passwort ändern').click(); await d.getByLabel('Aktuelles Passwort').fill(PW); await d.getByLabel('Neues Passwort', { exact: true }).fill('noch ein besseres'); await d.getByLabel('Neues Passwort wiederholen').fill('noch ein besseres'); await d.getByRole('button', { name: 'Passwort ändern', exact: true }).click(); await d.getByText('Passwort geändert.').waitFor();
  await d.getByRole('button', { name: 'Konto löschen' }).click(); await d.getByRole('button', { name: 'Endgültig löschen' }).click(); await d.getByRole('button', { name: 'Loslegen' }).waitFor();
  assert.equal(server.db.prepare("SELECT count(*) n FROM users WHERE name='dora'").get().n, 0); step('Passwort ändern, Konto löschen');
  if (shots) { await b.emulateMedia({ colorScheme: 'dark' }); await b.locator('.chat').click(); await b.screenshot({ path: `${shots}/5-dunkel.png` }); }
  assert.deepEqual(problems.filter((x) => !/net::ERR_FAILED|409/.test(x)), []); step('Keine unerwarteten Konsolenfehler'); // Abbruch und 409 sind Absicht
} finally { await browser.close(); await server.stop(); }
