// iPad-Ansicht: zwei Spalten, Home-Bildschirm-Hinweis
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createServer } from '../server.js';
const { chromium } = createRequire(import.meta.url)('playwright');
const shots = process.env.SHOTS, server = createServer({ inviteCode: 'code1' }); await new Promise((r) => server.listen(0, r));
const url = `http://localhost:${server.address().port}`, PW = 'ein gutes passwort', b = await chromium.launch(), bad = [];
try {
  const user = async (name, standalone) => {
    const c = await b.newContext({ viewport: { width: 1180, height: 820 }, deviceScaleFactor: 2, hasTouch: true, userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15' });
    await c.addInitScript(() => Object.defineProperty(navigator, 'maxTouchPoints', { get: () => 5 }));
    if (standalone) await c.addInitScript(() => { navigator.standalone = true; });
    const p = await c.newPage(); p.setDefaultTimeout(10000); p.on('pageerror', (e) => bad.push(e.message));
    await p.goto(`${url}/#einladung=code1`);
    if (!standalone) { await p.getByText('code1').waitFor(); await p.waitForTimeout(600); if (shots) await p.screenshot({ path: `${shots}/ipad-1.png` }); await p.getByRole('button', { name: 'Lieber hier' }).click(); }
    else { await p.goto('about:blank'); await p.goto(url); await p.getByLabel('Einladungscode').fill(`${url}/#einladung=code1`); }
    await p.getByLabel('Dein Name').fill(name); await p.getByLabel('App-Passwort', { exact: true }).fill(PW); await p.getByLabel('wiederholen').fill(PW);
    await p.getByRole('button', { name: 'Loslegen' }).click(); await p.locator('#side').getByText('Noch keine Chats.').waitFor(); return p;
  };
  const [a, x] = await Promise.all([user('mama'), user('ben', true)]);
  await a.getByRole('button', { name: 'ben schreiben' }).waitFor(); if (shots) await a.screenshot({ path: `${shots}/ipad-3.png` });
  await a.getByRole('button', { name: 'ben schreiben' }).click();
  const say = async (p, t) => { await p.getByRole('textbox', { name: 'Nachricht' }).fill(t); await p.getByRole('button', { name: 'Senden', exact: true }).click(); };
  await say(a, 'Kommst du am Sonntag zum Essen?');
  await x.locator('#side .chat').click(); await x.getByRole('button', { name: 'Annehmen' }).click(); await say(x, 'Na klar! Soll ich Kuchen mitbringen?');
  await a.locator('.msg', { hasText: 'Kuchen' }).waitFor(); await say(a, 'Unbedingt.');
  assert.equal(await a.locator('.person').count(), 0, 'nicht doppelt');
  await a.locator('#side .chat.here', { hasText: 'Unbedingt' }).waitFor(); assert.ok(await a.locator('#msgs').isVisible());
  if (shots) await a.screenshot({ path: `${shots}/ipad-2.png` });
  await a.setViewportSize({ width: 700, height: 900 }); await a.locator('#side').waitFor({ state: 'hidden' }); assert.equal(await a.locator('.msg').count(), 3);
  await a.setViewportSize({ width: 1180, height: 820 }); await a.locator('#side').getByRole('button', { name: 'Sperren' }).click(); await a.getByRole('button', { name: 'Entsperren' }).waitFor();
  assert.ok(await a.locator('#side').isHidden()); assert.equal(await a.locator('#side').innerHTML(), '');
  assert.deepEqual(bad, []); console.log('✓ iPad: zwei Spalten, Drehen, Sperren, Home-Bildschirm-Hinweis');
} finally { await b.close(); await server.stop(); }
