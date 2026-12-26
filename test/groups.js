// Gruppen mit vier echten Browsern
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createServer } from '../server.js';
const { chromium } = createRequire(import.meta.url)('playwright');
const shots = process.env.SHOTS, server = createServer({ inviteCode: 'x' }); await new Promise((r) => server.listen(0, r));
const url = `http://localhost:${server.address().port}`, PW = 'ein gutes passwort', br = await chromium.launch(), bad = [];
const step = (t) => console.log('✓', t);
const user = async (name) => {
  const p = await (await br.newContext({ viewport: { width: 390, height: 780 }, deviceScaleFactor: 2 })).newPage(); p.setDefaultTimeout(12000);
  p.on('pageerror', (e) => bad.push(`${name}: ${e.message}`)); p.on('console', (m) => ['error', 'warning'].includes(m.type()) && bad.push(`${name}: ${m.text()}`));
  await p.goto(`${url}/#einladung=x`); await p.getByLabel('Dein Name').fill(name); await p.getByLabel('App-Passwort', { exact: true }).fill(PW); await p.getByLabel('wiederholen').fill(PW);
  await p.getByRole('button', { name: 'Loslegen' }).click(); await p.getByText('Noch keine Chats.').waitFor(); return p;
};
const say = async (p, t) => { await p.getByRole('textbox', { name: 'Nachricht' }).fill(t); await p.getByRole('button', { name: 'Senden', exact: true }).click(); };
const seen = (p, t) => p.locator('.msg', { hasText: t }).waitFor();
const info = (p) => p.locator('.title').click(), back = (p) => p.getByRole('button', { name: 'Zurück' }).click();
const join = async (p) => { await p.locator('.chat', { hasText: 'Familie' }).click(); await p.getByRole('button', { name: 'Annehmen' }).click(); };
try {
  const [a, b, c, d] = await Promise.all(['anna', 'ben', 'cleo', 'dora'].map(user));
  await a.getByRole('button', { name: 'ben schreiben' }).waitFor();
  await a.getByRole('button', { name: 'Neuer Chat' }).click(); await a.getByRole('button', { name: 'Neue Gruppe' }).click();
  await a.getByLabel('Name der Gruppe').fill('Familie'); await a.getByLabel('ben').check(); await a.getByLabel('cleo').check();
  if (shots) await a.screenshot({ path: `${shots}/g1.png` });
  await a.getByRole('button', { name: 'Gruppe erstellen' }).click(); await say(a, 'Willkommen!');
  await Promise.all([join(b), join(c)]); await Promise.all([seen(b, 'Willkommen'), seen(c, 'Willkommen')]);
  await a.locator('.st.read').waitFor(); step('Gruppe erstellt, Einladung, blauer Haken erst wenn alle gelesen haben');
  // ben und cleo haben sich noch nie geschrieben
  await say(b, 'Hallo von ben'); await seen(c, 'Hallo von ben'); await seen(a, 'Hallo von ben'); await say(c, 'Hallo von cleo'); await seen(b, 'Hallo von cleo'); await seen(a, 'Hallo von cleo');
  assert.equal(await a.locator('.msg', { hasText: 'von cleo' }).locator('.from').innerText(), 'cleo'); step('Mitglieder ohne vorherigen Kontakt schreiben sich');
  const png = Buffer.from(await a.evaluate(() => { const x = document.createElement('canvas'); x.width = 600; x.height = 360; const g = x.getContext('2d'); g.fillStyle = '#e8b36b'; g.fillRect(0, 0, 600, 360); g.fillStyle = '#b4532a'; g.beginPath(); g.arc(300, 360, 190, 0, 7); g.fill(); return x.toDataURL().split(',')[1]; }), 'base64');
  await b.locator('input[type=file]').setInputFiles({ name: 'foto.png', mimeType: 'image/png', buffer: png });
  await a.locator('.pic img').waitFor(); await a.waitForTimeout(300); await back(c); await c.locator('.chat').click(); await c.locator('.pic img').waitFor(); step('Foto kommt bei allen an');
  // cleo ist gesperrt, bekommt es später
  await c.reload(); await say(a, 'Bist du da, cleo?'); await seen(b, 'Bist du da'); await a.waitForTimeout(400); assert.equal(await a.locator('.st').last().getAttribute('class'), 'st sent');
  await c.getByLabel('App-Passwort').fill(PW); await c.getByRole('button', { name: 'Entsperren' }).click(); await c.locator('.chat', { hasText: 'Familie' }).click(); await seen(c, 'Bist du da');
  await a.waitForFunction(() => [...document.querySelectorAll('.st')].at(-1).className === 'st read'); step('Gesperrtes Gerät holt nach');
  if (shots) await a.screenshot({ path: `${shots}/g2.png` });
  assert.equal(await b.locator('.chat').count(), 0); await back(b); assert.equal(await b.locator('.chat').count(), 1, 'keine Einzelchats entstanden'); await b.locator('.chat').click();
  // dora dazu, ben entfernt
  await info(a); await a.getByLabel('dora').check(); await a.getByRole('button', { name: 'Hinzufügen' }).click(); await a.getByRole('button', { name: 'dora entfernen' }).waitFor();
  if (shots) await a.screenshot({ path: `${shots}/g3.png` });
  await join(d); assert.equal(await d.locator('.msg').count(), 0); await say(d, 'Danke!'); await seen(b, 'Danke'); await seen(c, 'Danke');
  await a.getByRole('button', { name: 'ben entfernen' }).click(); await a.locator('dialog').getByRole('button', { name: 'Entfernen' }).click(); await b.getByText('Du bist nicht mehr in dieser Gruppe.').waitFor();
  await say(d, 'Ohne ben'); await seen(c, 'Ohne ben'); await b.waitForTimeout(300); assert.equal(await b.locator('.msg', { hasText: 'Ohne ben' }).count(), 0); step('Hinzufügen und Entfernen');
  // Verwalterin geht, Rolle geht weiter
  await a.getByRole('button', { name: 'Gruppe verlassen' }).click(); await a.locator('dialog').getByRole('button', { name: 'Verlassen' }).click(); await c.getByText('anna hat die Gruppe verlassen.').waitFor(); await d.getByText('anna hat die Gruppe verlassen.').waitFor();
  await info(c); await c.getByLabel('Name der Gruppe').fill('Zu zweit'); await c.getByRole('button', { name: 'Umbenennen' }).click(); await d.locator('.title', { hasText: 'Zu zweit' }).waitFor(); step('Verlassen, Verwaltung geht über, Umbenennen');
  assert.deepEqual(bad, []);
} finally { if (bad.length) console.log(bad); await br.close(); await server.stop(); }
