import { Core, Vault, freshData, parseLoc, TTLS, MAX_TEXT } from './core.js';
import { exists, wipe } from './vault.js';
import { safetyNumber, unb64 } from './crypto.js';
import * as push from './push.js';
import { MAX_MEMBERS, cleanTitle } from './groups.js';
import { EMOJI, isBigEmoji } from './emoji.js';
import { prepare, profilePic, kind, MAX_FILE } from './files.js';

const root = document.getElementById('app'), side = document.getElementById('side');
const wide = matchMedia('(min-width: 820px)'); // iPad & Computer: Liste links, Chat rechts
// Der Code steht hinter dem # im Link und wird deshalb beim Laden nicht übertragen.
const inviteFromLink = (() => { try { return decodeURIComponent(location.hash.match(/^#einladung=(.+)$/)?.[1] ?? ''); } catch { return ''; } })();
if (location.hash) history.replaceState(null, '', '/');
let core = null, view = { at: 'list' }, lastTouch = Date.now(), drafts = {};

// ---------- kleine Helfer: Text wird nie als HTML eingefügt ----------
function h(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k in e && k !== 'list') e[k] = v;
    else e.setAttribute(k, v);
  }
  e.append(...kids.flat().filter((x) => x != null && x !== false));
  return e;
}
const SVG = 'http://www.w3.org/2000/svg';
const ICONS = {
  back: 'M15 5l-7 7 7 7', plus: 'M12 5v14M5 12h14', send: 'M12 19V5M5.5 11.5L12 5l6.5 6.5', edit: 'M12 5v14M5 12h14',
  lock: 'M7 11V8a5 5 0 0 1 10 0v3M6 11h12a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1z',
  people: 'M9 5a3.2 3.2 0 1 1 0 6.4a3.2 3.2 0 0 1 0-6.4zM3 19c.4-3.4 2.8-5 6-5s5.6 1.6 6 5M16 5.4a3 3 0 0 1 0 5.8M17.5 14.3c2 .6 3.2 2.2 3.5 4.7',
  pin: 'M12 21s7-6.2 7-11.5a7 7 0 0 0-14 0C5 14.8 12 21 12 21zM12 7.2a2.4 2.4 0 1 1 0 4.8a2.4 2.4 0 0 1 0-4.8z',
  smile: 'M12 3a9 9 0 1 1 0 18a9 9 0 0 1 0-18zM9 9.5v.6M15 9.5v.6M8.2 14c2 2.6 5.6 2.6 7.6 0',
  photo: 'M5 5h14a1.5 1.5 0 0 1 1.5 1.5v11A1.5 1.5 0 0 1 19 19H5a1.5 1.5 0 0 1-1.5-1.5v-11A1.5 1.5 0 0 1 5 5zM4 16l4.5-4.5 4 4 3-3 4.5 4.5M15.5 8.7v.1',
  gear: 'M4 7h9M19 7h1M4 17h1M11 17h9M16 4.5a2.5 2.5 0 1 1 0 5a2.5 2.5 0 0 1 0-5zM8 14.5a2.5 2.5 0 1 1 0 5a2.5 2.5 0 0 1 0-5z',
};
function svg(box, cls, ...paths) {
  const s = document.createElementNS(SVG, 'svg');
  s.setAttribute('viewBox', box); s.setAttribute('class', cls); s.setAttribute('aria-hidden', 'true');
  for (const [d, c] of paths) { const p = document.createElementNS(SVG, 'path'); p.setAttribute('d', d); if (c) p.setAttribute('class', c); s.append(p); }
  return s;
}
const icon = (n) => svg('0 0 24 24', 'ico', [ICONS[n]]);
const logo = () => svg('0 0 100 90', 'logo', ['M28 4h44a24 24 0 0 1 24 24v18a24 24 0 0 1-24 24H50L30 86V70h-2A24 24 0 0 1 4 46V28A24 24 0 0 1 28 4z', 'body'], ['M36 28v6M64 28v6M34 46c8 10 24 10 32 0', 'face']);
const iconBtn = (name, label, onclick, cls = 'icon') => h('button', { type: 'button', className: cls, ariaLabel: label, title: label, onclick }, icon(name));
// Jeder Name bekommt immer denselben Farbton zwischen Schwarz und Hellgrau.
const pics = new Map();
function picUrl(img) {
  if (!pics.has(img)) pics.set(img, URL.createObjectURL(new Blob([unb64(img)], { type: 'image/jpeg' })));
  return pics.get(img);
}
const avatar = (name, big = '', img = null) => img ? h('img', { className: `avatar ${big}`, src: picUrl(img), alt: '' }) : h('span', { className: `avatar a${[...name].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 7) % 4} ${big}`, ariaHidden: 'true' }, name[0].toUpperCase());
const titleOf = (c) => (c.group ? c.title : c.name);
const face = (c, big = '') => (c.group ? h('span', { className: `avatar a0 ${big}`, ariaHidden: 'true' }, icon('people')) : avatar(c.name, big, c.accepted && c.pic));
const gate = (title, lead, ...kids) => { side.hidden = true; side.replaceChildren(); document.body.classList.remove('split'); return h('main', { className: 'gate' }, h('div', { className: 'hero' }, logo(), h('h1', {}, title), h('p', { className: 'lead' }, lead)), h('div', { className: 'sheet' }, ...kids)); };
const btn = (label, onclick, cls = 'primary') => h('button', { type: 'button', className: cls, onclick }, label);
const field = (label, input) => h('label', { className: 'field' }, h('span', {}, label), input);
const pwInput = (autocomplete) => h('input', { type: 'password', autocomplete, required: true });
const TTL_TEXT = { 0: 'Aus', 3600000: '1 Stunde', 86400000: '1 Tag', 604800000: '7 Tage', 2592000000: '30 Tage' };
const ERR = {
  invite: 'Der Einladungscode stimmt nicht.',
  taken: 'Dieser Name ist schon vergeben.', nouser: 'Diesen Namen gibt es nicht.', self: 'Das bist du selbst.',
  slow: 'Zu viele Versuche. Bitte warte ein paar Minuten.', offline: 'Keine Verbindung zum Server.',
  badkeys: 'Die Schlüssel dieses Kontakts sind ungültig. Kontakt wurde nicht hinzugefügt.',
};
const errText = (e) => ERR[e] ?? 'Das hat nicht geklappt. Bitte versuche es noch einmal.';
const time = (t) => new Date(t).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
const day = (t) => new Date(t).toLocaleDateString('de-DE', { day: 'numeric', month: 'long' });
const isToday = (t) => new Date(t).toDateString() === new Date().toDateString();

function confirmBox(title, text, action, danger = true) {
  return new Promise((ok) => {
    const d = h('dialog', { onclose: () => { d.remove(); ok(d.returnValue === 'yes'); } },
      h('h2', {}, title), h('p', {}, text),
      h('div', { className: 'row' }, btn('Abbrechen', () => d.close('no'), 'quiet'), btn(action, () => d.close('yes'), danger ? 'danger' : 'primary')));
    document.body.append(d); d.showModal();
  });
}
function form(onsubmit, ...kids) {
  const msg = h('p', { className: 'error', role: 'alert' });
  const f = h('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      const b = f.querySelector('[type=submit]'); b.disabled = true; msg.textContent = '';
      try { const err = await onsubmit(); if (err) msg.textContent = err; }
      catch (x) { console.error(x); msg.textContent = errText(); }
      b.disabled = false;
    },
  }, ...kids.slice(0, -1), msg, kids.at(-1));
  return f;
}
const submit = (t) => h('button', { type: 'submit', className: 'primary' }, t);
const show = (...kids) => root.replaceChildren(...kids.filter(Boolean));
const go = (at, name) => { closeMedia(); view = { at, name }; render(true); };
const top = (title, back, ...right) => h('header', {}, back && iconBtn('back', 'Zurück', back), title, ...right);

// ---------- Einrichten & Entsperren ----------
// iPhone/iPad: Safari und die App auf dem Home-Bildschirm haben getrennte Speicher.
// Das Konto muss deshalb gleich in der App angelegt werden.
const appleTouch = /iPhone|iPad/.test(navigator.userAgent) || (/Mac/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
function homeScreen() {
  const copied = h('p', { className: 'hint', role: 'status' });
  show(gate('Hol dir Plausch auf den Home-Bildschirm.', 'Das dauert nur einen Moment.',
    h('ol', { className: 'steps' },
      inviteFromLink && h('li', {}, 'Kopiere deinen Einladungscode: ', h('b', { className: 'code' }, inviteFromLink)),
      h('li', {}, 'Tippe in Safari auf das Teilen-Symbol (Viereck mit Pfeil nach oben).'),
      h('li', {}, 'Wähle „Zum Home-Bildschirm“ und tippe auf „Hinzufügen“.'),
      h('li', {}, 'Öffne Plausch vom Home-Bildschirm und lege dort dein Konto an.')),
    inviteFromLink && btn('Code kopieren', async () => { try { await navigator.clipboard.writeText(inviteFromLink); copied.textContent = 'Kopiert.'; } catch { copied.textContent = 'Bitte halte den Code gedrückt und kopiere ihn.'; } }), copied,
    btn('Lieber hier im Browser nutzen', onboarding, 'link')));
}
function onboarding() {
  const name = h('input', { autocapitalize: 'none', autocomplete: 'username', spellcheck: false, pattern: '[a-z0-9_]{3,20}', maxLength: 20, required: true, title: '3–20 Zeichen: a–z, 0–9 und _' });
  name.addEventListener('input', () => { name.value = name.value.toLowerCase(); });
  const code = h('input', { autocapitalize: 'none', autocomplete: 'off', spellcheck: false, maxLength: 300, value: inviteFromLink });
  const codeOf = () => { const v = code.value.trim(), m = v.match(/#einladung=(\S+)/); try { return m ? decodeURIComponent(m[1]) : v; } catch { return v; } }; // ganzer Link geht auch
  const a = pwInput('new-password'), b = pwInput('new-password');
  show(gate('Schön, dass du da bist.', 'Plausch gehört nur dir und deinen Liebsten.',
    form(async () => {
      if (a.value.length < 10) return 'Das App-Passwort braucht mindestens 10 Zeichen.';
      if (a.value !== b.value) return 'Die Passwörter stimmen nicht überein.';
      const vault = await Vault.create(a.value, freshData(name.value, codeOf()));
      const c = new Core(vault, onChange, onMessage);
      const err = await c.connect();
      if (err) { await c.stop(); await wipe(); return errText(err); }
      navigator.storage?.persist?.();
      core = c; core.onOnline = onOnline; go('list');
    },
    !inviteFromLink && field('Einladungscode oder Einladungslink', code), field('Dein Name (für andere sichtbar)', name), field('App-Passwort', a), field('App-Passwort wiederholen', b),
    h('p', { className: 'hint' }, 'Das Passwort verschlüsselt alles auf diesem Gerät. Es kann nicht zurückgesetzt werden, also merk es dir gut.'),
    submit('Loslegen'))));
  name.focus();
}
function unlock() {
  const pw = pwInput('current-password');
  show(gate('Willkommen zurück.', 'Deine Chats sind sicher verschlossen.',
    form(async () => {
      const vault = await Vault.unlock(pw.value);
      if (!vault) { pw.value = ''; pw.focus(); return 'Falsches Passwort.'; }
      core = new Core(vault, onChange, onMessage);
      core.onOnline = onOnline; lastTouch = Date.now(); core.connect(); go('list'); askReceipts();
    }, field('App-Passwort', pw), submit('Entsperren')),
    btn('Passwort vergessen?', async () => {
      if (await confirmBox('Alles zurücksetzen?', 'Ohne Passwort sind deine Nachrichten und dein Name verloren. Du kannst dieses Gerät leeren und mit einem neuen Namen neu anfangen.', 'Gerät leeren')) { await wipe(); onboarding(); }
    }, 'link')));
  pw.focus();
}
async function lock() {
  if (!core) return;
  const c = core; core = null; drafts = {}; closeMedia();
  for (const u of pics.values()) URL.revokeObjectURL(u);
  pics.clear();
  document.querySelectorAll('dialog').forEach((d) => d.remove());
  unlock();
  await c.stop();
}

// ---------- Ansichten ----------
const status = () => (core.superseded
  ? h('div', { className: 'banner' }, 'In einem anderen Fenster geöffnet. ', btn('Hier verwenden', () => core.connect(), 'link'))
  : !core.online && h('div', { className: 'banner', role: 'status' }, 'Verbinde … Nachrichten werden später gesendet.'));

function sysText(c, s) {
  if (s.text) return s.text;
  if (s.bad === 'identity') return `Warnung: Eine Nachricht unter dem Namen ${c.name} kam mit falschen Schlüsseln und wurde abgelehnt.`;
  if (s.bad) return 'Eine Nachricht konnte nicht entschlüsselt werden.';
  const who = s.me ? 'Du hast' : `${s.who ?? c.name} hat`;
  return s.ttl ? `${who} selbstlöschende Nachrichten eingestellt: ${TTL_TEXT[s.ttl]}.` : `${who} selbstlöschende Nachrichten ausgeschaltet.`;
}
function list(full) {
  if (wide.matches) { if (full || !root.querySelector('.idle')) show(h('main', { className: 'idle' }, h('div', { className: 'empty' }, logo(), h('h2', {}, 'Mit wem plauderst du?'), h('p', {}, 'Such dir links einen Chat aus.')))); }
  else show(...listParts());
}
function listParts() {
  const all = Object.values(core.d.contacts).filter((c) => !c.hidden && !c.blocked).sort((a, b) => b.at - a.at);
  const item = (c) => {
    const m = c.msgs.at(-1);
    const here = wide.matches && view.name === c.name;
    return h('li', {}, h('button', { className: `chat${c.unread ? ' fresh' : ''}${here ? ' here' : ''}`, onclick: () => go('chat', c.name) }, face(c),
      h('span', { className: 'name' }, titleOf(c), c.verified && h('span', { className: 'ok', title: 'Verifiziert' }, ' ✓')),
      h('time', {}, m ? (isToday(m.ts) ? time(m.ts) : day(m.ts)) : ''),
      h('span', { className: 'last' }, !c.accepted ? (c.group ? 'Einladung in eine Gruppe' : 'Möchte dir schreiben') : m ? (m.sys ? sysText(c, m.sys) : (m.me ? 'Du: ' : m.from ? `${m.from}: ` : '') + preview(m)) : 'Noch keine Nachrichten'),
      c.unread > 0 && h('span', { className: 'badge', ariaLabel: `${c.unread} ungelesen` }, String(c.unread))));
  };
  const people = core.people, person = (n) => {
    const old = Object.hasOwn(core.d.contacts, n) ? core.d.contacts[n] : null;
    const b = h('button', { type: 'button', className: 'person', ariaLabel: `${n} schreiben`, onclick: async () => {
      b.disabled = true;
      const err = await core.add(n);
      if (err) { b.disabled = false; await confirmBox('Hat nicht geklappt', errText(err), 'Verstanden', false); } else go('chat', n);
    } }, avatar(n, '', old?.accepted && old.pic), h('span', { className: 'name' }, n), h('span', { className: 'last' }, 'Tippen zum Schreiben'));
    return h('li', {}, b);
  };
  return [top(h('h1', {}, 'Plausch'), null, iconBtn('lock', 'Sperren', lock), iconBtn('gear', 'Einstellungen', () => go('settings'))), status(),
    h('main', {}, all.length || people.length ? h('div', { className: 'chats' },
      all.length ? h('ul', {}, all.map(item)) : h('p', { className: 'none' }, 'Noch keine Chats. Schreib jemandem aus deinen Kontakten.'),
      people.length > 0 && [h('h2', { className: 'group' }, 'Kontakte'), h('ul', { className: 'people' }, people.map(person))])
      : h('div', { className: 'empty' }, logo(), h('h2', {}, 'Noch keine Chats.'), h('p', {}, 'Frag jemanden nach dem Plausch-Namen und leg los. Deiner ist ', h('b', {}, core.d.name), '.'))),
    h('footer', { className: 'float' }, h('button', { type: 'button', className: 'primary', onclick: () => go('add') }, icon('edit'), 'Neuer Chat'))].filter(Boolean);
}
function add() {
  const name = h('input', { autocapitalize: 'none', autocomplete: 'off', spellcheck: false, required: true, maxLength: 20 });
  show(top(h('h1', {}, 'Neuer Chat'), () => go('list')), h('main', { className: 'pad' }, form(async () => {
    const n = name.value.trim().toLowerCase(), err = await core.add(n);
    if (err) return errText(err);
    go('chat', n);
  }, field('Name der Person', name), h('p', { className: 'hint' }, 'Alle aus eurem Kreis findest du auch in der Chatliste unter „Kontakte“.'), submit('Chat öffnen')),
    h('div', { className: 'or' }, h('button', { type: 'button', className: 'quiet wide', onclick: () => go('newgroup') }, icon('people'), 'Neue Gruppe'))));
  if (matchMedia('(pointer: fine)').matches) name.focus();
}

// ---------- Gruppen ----------
const circle = () => [...new Set([...(core.d.members ?? []), ...Object.values(core.d.contacts).filter((c) => !c.group && c.accepted).map((c) => c.name)])]
  .filter((n) => n !== core.d.name && !core.d.contacts[n]?.blocked).sort();
function chooser(names) {
  const boxes = names.map((n) => h('input', { type: 'checkbox', className: 'switch', value: n }));
  return { el: h('div', { className: 'pickers' }, names.map((n, i) => h('label', { className: 'toggle' }, avatar(n, 'small', core.d.contacts[n]?.accepted && core.d.contacts[n].pic), h('span', {}, n), boxes[i]))), get: () => boxes.filter((b) => b.checked).map((b) => b.value) };
}
function newgroup() {
  const title = h('input', { required: true, maxLength: 40, autocomplete: 'off' }), names = circle(), pick = chooser(names);
  show(top(h('h1', {}, 'Neue Gruppe'), () => go('add')), h('main', { className: 'pad' }, names.length ? form(async () => {
    if (!cleanTitle(title.value)) return 'Gib der Gruppe einen Namen.';
    const who = pick.get();
    if (!who.length) return 'Wähle mindestens eine Person aus.';
    if (who.length >= MAX_MEMBERS) return `Eine Gruppe kann höchstens ${MAX_MEMBERS} Mitglieder haben.`;
    go('chat', await core.createGroup(title.value, who));
  }, field('Name der Gruppe', title), h('h2', {}, 'Wer ist dabei?'), pick.el, submit('Gruppe erstellen')) : h('p', { className: 'hint' }, 'Es ist noch niemand da. Lade zuerst jemanden ein.')));
}
function groupInfo(g) {
  const admin = g.admin === core.d.name && !g.left, again = () => { if (core?.d.contacts[g.name]) go('info', g.name); };
  const rest = circle().filter((n) => !g.members.includes(n)), pick = chooser(rest), title = h('input', { value: g.title, required: true, maxLength: 40, autocomplete: 'off' });
  show(top(h('h1', {}, ''), () => go('chat', g.name)), h('main', { className: 'pad' },
    h('div', { className: 'profile' }, face(g, 'big'), h('h2', {}, g.title), h('p', { className: 'hint' }, g.left ? 'Du bist nicht mehr dabei' : `${g.members.length} ${g.members.length === 1 ? 'Mitglied' : 'Mitglieder'}`)),
    section('Mitglieder', h('div', { className: 'pickers' }, g.members.map((n) => h('div', { className: 'toggle' }, avatar(n, 'small', core.d.contacts[n]?.accepted && core.d.contacts[n].pic),
      h('span', {}, n === core.d.name ? `${n} (du)` : n, n === g.admin && h('small', {}, 'Verwaltet die Gruppe')),
      admin && n !== core.d.name && h('button', { type: 'button', className: 'link', ariaLabel: `${n} entfernen`, onclick: async () => { if (await confirmBox(`${n} entfernen?`, 'Neue Nachrichten der Gruppe kommen dort dann nicht mehr an.', 'Entfernen')) { await core.editGroup(g, { members: g.members.filter((x) => x !== n) }); again(); } } }, 'Entfernen'))))),
    admin && rest.length > 0 && section('Hinzufügen', form(async () => {
      const who = pick.get();
      if (!who.length) return 'Wähle mindestens eine Person aus.';
      if (g.members.length + who.length > MAX_MEMBERS) return `Eine Gruppe kann höchstens ${MAX_MEMBERS} Mitglieder haben.`;
      await core.editGroup(g, { members: [...g.members, ...who] }); again();
    }, pick.el, h('p', { className: 'hint' }, 'Neue Mitglieder sehen nur, was ab jetzt geschrieben wird.'), submit('Hinzufügen'))),
    admin && section('Name', form(async () => { if (!cleanTitle(title.value)) return 'Gib der Gruppe einen Namen.'; await core.editGroup(g, { title: title.value }); again(); }, field('Name der Gruppe', title), submit('Umbenennen'))),
    g.accepted && !g.left && section('Selbstlöschende Nachrichten', field('Neue Nachrichten löschen nach', select(g.ttl, ttlOptions, (v) => core.setTtl(g, v))), h('p', { className: 'hint' }, 'Gilt für alle in der Gruppe.')),
    section('Chat', h('div', { className: 'stack' },
      btn('Verlauf löschen', async () => { if (await confirmBox('Verlauf löschen?', 'Der Verlauf wird nur auf diesem Gerät gelöscht.', 'Löschen')) { await core.run(() => { g.msgs = []; g.unread = 0; }); core.gc(); go('chat', g.name); } }, 'quiet'),
      btn(g.left ? 'Gruppe löschen' : 'Gruppe verlassen', () => leave(g), 'danger')))));
}
async function leave(g) {
  if (!await confirmBox(g.left ? 'Gruppe löschen?' : 'Gruppe verlassen?', 'Der Verlauf wird auf diesem Gerät gelöscht.', g.left ? 'Löschen' : 'Verlassen')) return;
  await core.leaveGroup(g); go('list');
}

const ST = { up: ['◷', 'Wird hochgeladen'], wait: ['◷', 'Wartet auf Verbindung'], sent: ['◷', 'Unterwegs'], dlv: ['✓', 'Angekommen'], read: ['✓', 'Gelesen'], fail: ['!', 'Nicht gesendet'] };
const KIND = { image: 'Foto', video: 'Video', audio: 'Audio', file: 'Datei' };
const WHY = { toobig: 'Die Datei ist zu groß.', storage: 'Der Speicher auf dem Server ist voll.', missing: 'Die Datei fehlt auf diesem Gerät.' };
const preview = (m) => (m.loc ? 'Standort' : m.file ? KIND[kind(m.file.mime)] + (kind(m.file.mime) === 'file' ? `: ${m.file.name}` : '') : m.text);
const bytes = (n) => (n < 1e6 ? `${Math.max(1, Math.round(n / 1e3))} KB` : `${(n / 1e6).toFixed(1).replace('.', ',')} MB`);

// Entschlüsselte Dateien liegen nur im Arbeitsspeicher und nur, solange der Chat offen ist.
const urls = new Map(), opening = new Set();
function closeMedia(keep = new Set()) { for (const [id, u] of urls) if (!keep.has(id)) { URL.revokeObjectURL(u); urls.delete(id); } }
async function openMedia(f) {
  if (urls.has(f.lid) || opening.has(f.lid) || !core) return;
  opening.add(f.lid);
  const c = core, name = view.name;
  try {
    const blob = await c.readFile(f);
    if (core === c && view.at === 'chat' && view.name === name) { urls.set(f.lid, URL.createObjectURL(blob)); render(); }
  } catch (e) { console.warn(e); if (core === c) await c.run(() => { f.have = false; f.gone = true; }); }
  finally { opening.delete(f.lid); }
}
const saveLink = (f, url, label) => h('a', { href: url, download: f.name, className: 'filebtn' }, label);
function zoom(f, url) {
  const d = h('dialog', { className: 'photo', onclose: () => d.remove() }, h('img', { src: url, alt: 'Foto' }),
    h('div', { className: 'row' }, btn('Schließen', () => d.close(), 'quiet'), saveLink(f, url, 'Speichern')));
  document.body.append(d); d.showModal();
}
// Keine eingebettete Karte: sonst erführe ein Kartendienst den Ort, ohne dass jemand darauf tippt.
function placeCard({ lat, lon, acc }) {
  const at = `${lat},${lon}`, url = /iPhone|iPad|Mac/.test(navigator.userAgent) ? `https://maps.apple.com/?ll=${at}&q=${at}` : `https://www.google.com/maps/search/?api=1&query=${at}`;
  return h('a', { className: 'place', href: url, target: '_blank', rel: 'noopener noreferrer' }, h('span', { className: 'pin' }, icon('pin')),
    h('span', {}, h('b', {}, 'Standort'), h('span', {}, `auf etwa ${acc < 1000 ? `${Math.max(acc, 1)} m` : `${Math.round(acc / 1000)} km`} genau`), h('u', {}, 'In Karten öffnen')));
}
async function sendPlace(c) {
  if (!await confirmBox('Standort senden?', `${c.group ? `Alle in „${c.title}“ sehen` : `${c.name} sieht`} dann, wo du gerade bist. Es wird nur dieser eine Ort gesendet, keine laufende Verfolgung.`, 'Senden', false)) return;
  const cur = core;
  try {
    const { coords: p } = await new Promise((ok, no) => navigator.geolocation.getCurrentPosition(ok, no, { enableHighAccuracy: true, timeout: 20_000, maximumAge: 30_000 }));
    if (core && core === cur) await core.send(c, '', parseLoc({ lat: p.latitude, lon: p.longitude, acc: p.accuracy }));
  } catch (e) {
    console.warn('Standort:', e.message);
    if (core === cur) await confirmBox('Standort nicht gefunden', e.code === 1 ? 'Erlaube Plausch den Zugriff auf deinen Standort in den Einstellungen deines Geräts.' : 'Dein Gerät konnte den Standort gerade nicht bestimmen. Versuche es noch einmal.', 'Verstanden', false);
  }
}
function media(c, m) {
  const f = m.file, k = kind(f.mime), url = urls.get(f.lid), p = core.progress.get(f.lid);
  const label = k === 'file' ? f.name : KIND[k];
  if (f.gone) return h('p', { className: 'gone' }, `${label} ist nicht mehr verfügbar.`);
  if (p != null && !f.have) return h('p', { className: 'gone' }, `${label} wird geladen … ${Math.round(p * 100)} %`);
  if (!f.have) return h('button', { type: 'button', className: 'filebtn', disabled: !c.accepted, onclick: () => core.download(c, m).catch(() => {}) }, `${label} laden · ${bytes(f.size)}`);
  if (!url) return k === 'image' ? h('p', { className: 'gone' }, 'Foto wird geöffnet …')
    : h('button', { type: 'button', className: 'filebtn', onclick: () => openMedia(f) }, `${label} öffnen · ${bytes(f.size)}`);
  if (k === 'image') return h('button', { type: 'button', className: 'pic', ariaLabel: 'Foto vergrößern', onclick: () => zoom(f, url) }, h('img', { src: url, alt: 'Foto', ...(f.w && f.h && { width: f.w, height: f.h }) }));
  if (k === 'file') return saveLink(f, url, `${f.name} speichern`);
  return h('div', {}, h(k, { src: url, controls: true, preload: 'metadata', playsInline: true }), saveLink(f, url, 'Speichern'));
}
function messages(c) {
  const out = []; let last = '';
  const put = (key, sig, make) => out.push({ key, sig, make });
  for (const m of c.msgs) {
    const d = isToday(m.ts) ? 'Heute' : day(m.ts);
    if (d !== last) { last = d; put(`tag-${d}`, d, () => h('li', { className: 'day' }, d)); }
    if (m.sys) { put(m.id, '', () => h('li', { className: m.sys.bad ? 'sys warn' : 'sys' }, sysText(c, m.sys))); continue; }
    const st = m.me && ST[m.st], f = m.file, p = f && core.progress.get(f.lid);
    const foot = () => h('small', {}, (m.exp || m.ttl) ? h('span', { title: 'Löscht sich selbst' }, '⏱ ') : null, m.st === 'up' && p != null ? `${Math.round(p * 100)} % ` : '', time(m.ts),
      st && h('span', { className: `st ${m.st}`, title: st[1], ariaLabel: st[1] }, ` ${st[0]}`));
    // Körper und Fußzeile getrennt: ein neues Häkchen darf ein laufendes Video nicht neu starten.
    const body = f ? [urls.get(f.lid), f.have, f.gone, !f.have && p, c.accepted].join() : 'text';
    out.push({ key: m.id, sig: body, foot, footSig: [m.st, p, m.exp].join(), make: () => h('li', { className: `msg ${m.me ? 'me' : 'you'}` }, m.from ? h('span', { className: 'from' }, m.from) : null, f ? media(c, m) : m.loc ? placeCard(m.loc) : h('p', { dir: 'auto', className: isBigEmoji(m.text) ? 'big' : '' }, m.text),
      m.st === 'fail' && WHY[m.why] ? h('p', { className: 'gone' }, WHY[m.why]) : null, foot()) });
    if (m.st === 'fail') out.at(-1).sig += '!';
  }
  // Aufeinanderfolgende Nachrichten einer Person rücken zusammen.
  const side = (i) => c.msgs[i] && !c.msgs[i].sys && (c.msgs[i].me ? 'me' : c.msgs[i].from ?? 'you');
  const place = new Map(c.msgs.map((m, i) => [m.id, i]));
  for (const x of out) {
    const i = place.get(x.key), m = c.msgs[i];
    if (!m || m.sys) continue;
    const near = (j) => side(j) === side(i) && Math.abs(c.msgs[j].ts - m.ts) < 3e5;
    x.cls = `msg ${m.me ? 'me' : 'you'}${m.file && kind(m.file.mime) === 'image' ? ' photo-msg' : ''}${near(i - 1) ? ' joined' : ''}${near(i + 1) ? '' : ' tail'}`;
  }
  return out;
}
// Ändert nur, was sich geändert hat, und hängt bestehende Einträge nie um.
function patch(ul, items) {
  const have = new Map([...ul.children].map((e) => [e._key, e])), want = new Set(items.map((i) => i.key));
  for (const [k, e] of have) if (!want.has(k)) e.remove();
  let at = ul.firstChild;
  for (const i of items) {
    let e = have.get(i.key);
    if (!e || e._sig !== i.sig) {
      const n = i.make(); n._key = i.key; n._sig = i.sig; n._foot = i.footSig;
      if (e) { if (at === e) at = n; e.replaceWith(n); } else ul.insertBefore(n, at);
      e = n;
    } else {
      if (e._foot !== i.footSig) { e.lastChild.replaceWith(i.foot()); e._foot = i.footSig; }
      if (e !== at) ul.insertBefore(e, at);
    }
    if (i.cls && e.className !== i.cls) e.className = i.cls;
    at = e.nextSibling;
  }
}
async function attach(c, files) {
  for (const file of files) {
    const cur = core;
    if (!file.size) continue;
    if (file.size > MAX_FILE) { await confirmBox('Zu groß', `„${file.name}“ hat ${bytes(file.size)}. Möglich sind höchstens ${bytes(MAX_FILE)}.`, 'Verstanden', false); continue; }
    const x = await prepare(file);
    if (!x.clean && !await confirmBox('Trotzdem senden?', `Aus „${file.name}“ ließen sich Angaben wie der Aufnahmeort nicht entfernen.`, 'Senden', false)) continue;
    if (core !== cur) return;
    try { await core.sendFile(c, x); }
    catch (e) { console.warn(e); await confirmBox('Hat nicht geklappt', 'Die Datei konnte nicht gespeichert werden. Vielleicht ist der Speicher dieses Geräts voll.', 'Verstanden', false); }
  }
}
function chat(c, full) {
  let ul = document.getElementById('msgs');
  // Mitglied oder Name der Gruppe geändert: Kopf und Eingabe neu aufbauen
  const shape = c.group ? [c.title, c.members, c.left].join() : '';
  if (ul && ul._shape !== shape) full = true;
  if (full || !ul) {
    const box = h('textarea', { rows: 1, maxLength: MAX_TEXT, placeholder: 'Nachricht', ariaLabel: 'Nachricht', value: drafts[c.name] ?? '' });
    const send = () => { const t = box.value.trim(); if (!t) return; box.value = ''; delete drafts[c.name]; box.style.height = ''; core.send(c, t); closeTray(); box.focus(); };
    const changed = () => { drafts[c.name] = box.value; box.style.height = 'auto'; box.style.height = `${Math.min(box.scrollHeight, 140)}px`; };
    box.addEventListener('input', changed);
    const tray = h('div', { id: 'tray', hidden: true });
    let open = '';
    const closeTray = () => { tray.hidden = true; open = ''; };
    const toggle = (name, ...kids) => { if (open === name) return closeTray(); open = name; tray.className = name; tray.replaceChildren(...kids); tray.hidden = false; tray.scrollTop = 0; };
    const insert = (e) => { if (box.value.length + e.length > MAX_TEXT) return; box.setRangeText(e, box.selectionStart, box.selectionEnd, 'end'); changed(); };
    const smileys = () => toggle('emojis', ...EMOJI.map(([name, all]) => h('section', { ariaLabel: name }, h('h2', {}, name), h('div', {}, all.map((e) => h('button', { type: 'button', onclick: () => insert(e) }, e))))));
    const extras = () => toggle('extras',
      h('button', { type: 'button', onclick: () => { closeTray(); pick.click(); } }, icon('photo'), 'Foto, Video oder Datei'),
      h('button', { type: 'button', onclick: () => { closeTray(); sendPlace(c); } }, icon('pin'), 'Standort'));
    box.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && matchMedia('(pointer: fine)').matches) { e.preventDefault(); send(); } });
    ul = h('ul', { id: 'msgs', className: 'msgs', ariaLive: 'polite' }); ul._shape = shape;
    const pick = h('input', { type: 'file', multiple: true, hidden: true, ariaLabel: 'Datei auswählen', onchange: () => { const f = [...pick.files]; pick.value = ''; attach(c, f); } });
    show(top(h('button', { className: 'title', onclick: () => go('info', c.name) }, face(c, 'small'), h('span', {}, h('b', {}, titleOf(c)), h('small', {}, c.group ? c.members.join(', ') : c.verified ? 'Verifiziert ✓' : 'Sicherheit & Infos'))), () => go('list')),
      h('div', { id: 'status' }), ul, c.accepted && tray,
      c.group && (c.left || c.members.length < 2) ? h('footer', { className: 'request' }, h('p', {}, c.left ? 'Du bist nicht mehr in dieser Gruppe.' : 'Außer dir ist niemand mehr in dieser Gruppe.'))
        : c.accepted ? h('footer', { className: 'compose' }, pick, iconBtn('plus', 'Anhängen', extras), h('div', { className: 'write' }, box, iconBtn('smile', 'Smileys', smileys)), iconBtn('send', 'Senden', send, 'send'))
        : h('footer', { className: 'request' }, h('p', {}, c.group ? `${c.admin} lädt dich in die Gruppe „${c.title}“ ein.` : `${c.name} möchte dir schreiben. Kennst du diese Person?`),
          h('div', { className: 'row' }, c.group ? btn('Ablehnen', () => leave(c), 'danger') : btn('Blockieren', () => block(c), 'danger'), btn('Annehmen', async () => { await core.accept(c); render(true); }))));
    if (c.accepted && matchMedia('(pointer: fine)').matches) box.focus();
  }
  const shown = document.querySelector('.title .avatar'), img = (c.accepted && c.pic) || null; // neues Bild sofort zeigen
  if (full) shown._img = img; else if (shown._img !== img) { const n = avatar(c.name, 'small', img); n._img = img; shown.replaceWith(n); }
  const atEnd = full || ul.scrollHeight - ul.scrollTop - ul.clientHeight < 80;
  document.getElementById('status').replaceChildren(...[status()].filter(Boolean));
  patch(ul, messages(c));
  const down = () => { ul.scrollTop = ul.scrollHeight; };
  if (atEnd) { down(); for (const i of ul.querySelectorAll('img')) if (!i.complete) i.addEventListener('load', down, { once: true }); }
  closeMedia(new Set(c.msgs.map((m) => m.file?.lid)));
  // Fotos von angenommenen Kontakten kommen von selbst, Videos und Dateien erst auf Tippen.
  for (const m of c.msgs) if (m.file && kind(m.file.mime) === 'image') { if (m.file.have) openMedia(m.file); else if (c.accepted) core.download(c, m).catch(() => {}); }
  if (document.visibilityState === 'visible') core.markRead(c);
}
async function block(c) {
  if (!await confirmBox(`${c.name} blockieren?`, 'Du bekommst keine Nachrichten mehr von dieser Person. Sie erfährt nichts davon.', 'Blockieren')) return;
  await core.run(() => { c.blocked = true; c.unread = 0; }); go('list');
}
const select = (value, options, onchange) => {
  const s = h('select', { onchange: () => onchange(Number(s.value)) }, options.map(([v, t]) => h('option', { value: v, selected: v === value }, t)));
  return s;
};
const ttlOptions = TTLS.map((t) => [t, TTL_TEXT[t]]);
const section = (title, ...kids) => h('section', {}, h('h2', {}, title), ...kids);

function info(c) {
  const nums = safetyNumber({ name: core.d.name, ed: core.d.keys.ed, ik: core.d.keys.ik }, c);
  show(top(h('h1', {}, ''), () => go('chat', c.name)), h('main', { className: 'pad' },
    h('div', { className: 'profile' }, avatar(c.name, 'big', c.accepted && c.pic), h('h2', {}, c.name), h('p', { className: 'hint' }, c.verified ? 'Verifiziert ✓' : 'Noch nicht verifiziert')),
    section('Sicherheitsnummer', h('p', {}, `Vergleiche diese Nummer mit ${c.name}, am besten persönlich oder am Telefon. Ist sie auf beiden Geräten gleich, liest niemand mit.`),
      h('div', { className: 'numbers' }, nums.map((n) => h('span', {}, n))),
      btn(c.verified ? 'Verifizierung aufheben' : 'Nummer stimmt überein', async () => { await core.run(() => { c.verified = !c.verified; }); go('info', c.name); }, c.verified ? 'quiet' : 'primary')),
    c.accepted && section('Selbstlöschende Nachrichten', field('Neue Nachrichten löschen nach', select(c.ttl, ttlOptions, (v) => core.setTtl(c, v))),
      h('p', { className: 'hint' }, 'Gilt für beide. Bei dir ab dem Senden, beim Gegenüber ab dem Lesen.')),
    section('Chat', h('div', { className: 'stack' },
      btn('Verlauf löschen', async () => { if (await confirmBox('Verlauf löschen?', 'Der Verlauf wird nur auf diesem Gerät gelöscht.', 'Löschen')) { await core.run(() => { c.msgs = []; c.unread = 0; c.hidden = true; }); core.gc(); go('list'); } }, 'quiet'),
      btn('Blockieren', () => block(c), 'danger')))));
}
function settings() {
  const s = core.d.settings, set = (k) => (v) => core.run(() => { s[k] = v; });
  const toggle = (label, hint, key, before, off) => {
    const i = h('input', { type: 'checkbox', className: 'switch', checked: s[key], onchange: async () => { if (i.checked && before && !await before()) i.checked = false; if (!i.checked) await off?.(); set(key)(i.checked); } });
    return h('label', { className: 'toggle' }, h('span', {}, label, h('small', {}, hint)), i);
  };
  const pick = h('input', { type: 'file', accept: 'image/*', hidden: true, ariaLabel: 'Profilbild auswählen', onchange: async () => {
    const f = pick.files[0], cur = core; if (!f) return;
    try { const img = await profilePic(f); if (core !== cur) return; await core.setPic(img); go('settings'); }
    catch (e) { console.warn(e); await confirmBox('Hat nicht geklappt', 'Dieses Bild lässt sich nicht öffnen. Versuche es mit einem anderen.', 'Verstanden', false); }
  } });
  const blocked = Object.values(core.d.contacts).filter((c) => c.blocked);
  const old = pwInput('current-password'), a = pwInput('new-password'), b = pwInput('new-password');
  const pwForm = form(async () => {
    if (a.value.length < 10) return 'Das neue Passwort braucht mindestens 10 Zeichen.';
    if (a.value !== b.value) return 'Die neuen Passwörter stimmen nicht überein.';
    const check = await Vault.unlock(old.value);
    if (!check) return 'Das aktuelle Passwort ist falsch.';
    check.forget(); await core.vault.changePassword(a.value);
    pwForm.replaceChildren(h('p', { role: 'status' }, 'Passwort geändert.'));
  }, field('Aktuelles Passwort', old), field('Neues Passwort', a), field('Neues Passwort wiederholen', b), submit('Passwort ändern'));
  show(top(h('h1', {}, 'Einstellungen'), () => go('list')), h('main', { className: 'pad' },
    h('section', { className: 'me-card' }, h('button', { type: 'button', className: 'mypic', ariaLabel: 'Profilbild ändern', onclick: () => pick.click() }, avatar(core.d.name, 'big', core.d.pic?.img), h('span', {}, icon('edit'))), pick,
      core.d.pic?.img && btn('Bild entfernen', async () => { await core.setPic(null); go('settings'); }, 'link'), h('p', { className: 'myname' }, core.d.name), h('p', { className: 'hint' }, 'Gib ihn weiter, damit andere dir schreiben können.'),
      btn('Jemanden einladen', invite, 'quiet')),
    section('Privatsphäre',
      toggle('Lesebestätigungen senden', 'Andere sehen einen blauen Haken, wenn du gelesen hast', 'readReceipts'),
      toggle('Anfragen von Unbekannten', 'Aus: Nur Kontakte, die du selbst hinzufügst', 'strangers'),
      toggle('Benachrichtigungen', 'Ohne Namen und Text', 'notify', allowPush, () => push.disable(core)),
      field('Neue Chats: Nachrichten löschen nach', select(s.defaultTtl, ttlOptions, set('defaultTtl')))),
    section('App-Sperre', field('Automatisch sperren nach', select(s.autoLock, [[1, '1 Minute'], [5, '5 Minuten'], [15, '15 Minuten'], [60, '1 Stunde']], set('autoLock'))),
      h('details', {}, h('summary', {}, 'App-Passwort ändern'), pwForm)),
    blocked.length > 0 && section('Blockiert', blocked.map((c) => h('div', { className: 'toggle' }, h('span', {}, c.name), btn('Freigeben', async () => { await core.run(() => { c.blocked = false; }); go('settings'); }, 'link')))),
    section('Konto', btn('Konto löschen', async () => {
      if (!await confirmBox('Konto löschen?', 'Dein Konto, deine Schlüssel und alle Nachrichten auf diesem Gerät werden endgültig gelöscht. Dein Name kann danach nie wieder vergeben werden.', 'Endgültig löschen')) return;
      const r = await core.ask('delete');
      if (!r.ok) { await confirmBox('Nicht gelöscht', errText(r.err), 'OK', false); return; }
      await push.disable(null).catch(() => {}); const c = core; core = null; await c.stop(); await wipe(); onboarding();
    }, 'danger'))));
}

function render(full = false) {
  if (!core) return;
  const c = view.name && core.d.contacts[view.name], y = side.querySelector('main')?.scrollTop;
  side.hidden = !wide.matches; document.body.classList.toggle('split', wide.matches);
  side.replaceChildren(...(wide.matches ? listParts() : []));
  if (y) side.querySelector('main').scrollTop = y;
  if (view.at === 'chat' && c) chat(c, full);
  else if (view.at === 'list') list(full);
  else if (full) ({ add, newgroup, settings, info: () => (c?.group ? groupInfo(c) : c ? info(c) : go('list')) })[view.at]();
}
wide.addEventListener('change', () => { if (view.at === 'chat' || view.at === 'list') render(true); else render(); });
function onChange() { if (core) render(); }
function onMessage(c) {
  if (document.visibilityState === 'visible' || !core?.d.settings.notify) return;
  push.notify().catch(() => {});
}
// Bestehende Konten hatten Lesebestätigungen aus: einmal fragen statt still umstellen.
async function askReceipts() {
  const c = core, s = c.d.settings;
  if (s.receiptsAsked) return;
  const yes = s.readReceipts || await confirmBox('Neu: blaue Haken', 'Ein Haken wird blau, sobald eine Nachricht gelesen wurde. Sollen andere sehen, wenn du ihre Nachrichten gelesen hast? Du kannst das jederzeit in den Einstellungen ändern.', 'Ja, zeigen', false);
  if (core === c) await c.run(() => { s.readReceipts = yes; s.receiptsAsked = true; });
}
function onOnline() { if (core?.d.settings.notify) push.enable(core).catch(console.warn); }
async function allowPush() {
  if (!push.supported()) {
    await confirmBox('Noch nicht möglich', 'Auf dem iPhone: Tippe in Safari auf „Teilen“, dann auf „Zum Home-Bildschirm“, und öffne Plausch von dort. Auf anderen Geräten brauchst du einen aktuellen Browser.', 'Verstanden', false);
    return false;
  }
  if (await Notification.requestPermission() !== 'granted') {
    await confirmBox('Nicht erlaubt', 'Erlaube Plausch Benachrichtigungen in den Einstellungen deines Geräts.', 'Verstanden', false);
    return false;
  }
  try { await push.enable(core); return true; }
  catch (e) { console.warn(e); await confirmBox('Hat nicht geklappt', 'Benachrichtigungen konnten nicht eingerichtet werden. Prüfe deine Verbindung und versuche es noch einmal.', 'Verstanden', false); return false; }
}
async function invite() {
  const url = `${location.origin}/${core.d.invite ? `#einladung=${encodeURIComponent(core.d.invite)}` : ''}`;
  const text = `Schreib mir auf Plausch! Mein Name dort: ${core.d.name}`;
  try {
    if (navigator.share) return await navigator.share({ text, url });
    await navigator.clipboard.writeText(`${text}\n${url}`);
    await confirmBox('Einladung kopiert', 'Füge sie in eine Nachricht an deine Familie oder Freunde ein. Der Link gilt für alle, die ihn haben.', 'OK', false);
  } catch (e) { if (e.name !== 'AbortError') await confirmBox('Einladungslink', url, 'OK', false); }
}

// ---------- Automatische Sperre & Sichtschutz ----------
const idle = () => core && Date.now() - lastTouch > core.d.settings.autoLock * 60_000;
for (const e of ['pointerdown', 'keydown']) addEventListener(e, () => { if (idle()) lock(); else lastTouch = Date.now(); }, true);
setInterval(() => { if (idle()) lock(); }, 5000);
addEventListener('timeupdate', () => { if (!document.hidden && !idle()) lastTouch = Date.now(); }, true); // beim Videoschauen nicht sperren
document.addEventListener('visibilitychange', () => {
  document.body.classList.toggle('cover', document.hidden);
  if (!document.hidden) { if (idle()) lock(); else render(); }
});

// Nur ein Fenster darf den Tresor benutzen, sonst geraten die Schlüssel durcheinander.
async function boot() {
  if (!globalThis.isSecureContext || !navigator.locks) return show(gate('Fast geschafft.', 'Plausch braucht eine sichere Verbindung (https) und einen aktuellen Browser.'));
  navigator.locks.request('plausch', { ifAvailable: true }, async (l) => {
    if (!l) return show(gate('Schon offen.', 'Plausch läuft gerade in einem anderen Fenster.', btn('Erneut versuchen', () => location.reload())));
    (await exists() ? unlock : appleTouch && !navigator.standalone ? homeScreen : onboarding)();
    await new Promise(() => {});
  });
}
boot();
