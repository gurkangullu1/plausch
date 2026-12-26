// Konto aus einer älteren Version: Nachfrage zu Lesebestätigungen erscheint genau einmal.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createServer } from '../server.js';
const { chromium } = createRequire(import.meta.url)('playwright');
const server = createServer(); await new Promise((r) => server.listen(0, r));
const url = `http://localhost:${server.address().port}`, PW = 'ein gutes passwort', b = await chromium.launch();
try {
  const p = await (await b.newContext()).newPage(); p.setDefaultTimeout(10000);
  await p.route('**/app.js', async (r) => { const x = await r.fetch(), t = await x.text(), old = t.replace(/readReceipts:!0,receiptsAsked:!0,/, 'readReceipts:!1,'); assert.notEqual(t, old); await r.fulfill({ response: x, body: old }); });
  await p.goto(url); await p.getByLabel('Dein Name').fill('oma'); await p.getByLabel('App-Passwort', { exact: true }).fill(PW); await p.getByLabel('wiederholen').fill(PW);
  await p.getByRole('button', { name: 'Loslegen' }).click(); await p.getByText('Noch keine Chats.').waitFor();
  await p.unroute('**/app.js');
  const unlock = async () => { await p.reload(); await p.getByLabel('App-Passwort').fill(PW); await p.getByRole('button', { name: 'Entsperren' }).click(); await p.getByText('Noch keine Chats.').waitFor(); };
  await unlock(); await p.getByRole('button', { name: 'Ja, zeigen' }).click(); await p.getByRole('button', { name: 'Einstellungen' }).click();
  assert.ok(await p.getByLabel('Lesebestätigungen').isChecked());
  await unlock(); await p.waitForTimeout(400); assert.equal(await p.locator('dialog').count(), 0);
  console.log('✓ Älteres Konto: einmalige Nachfrage zu blauen Haken');
} finally { await b.close(); await server.stop(); }
