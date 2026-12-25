let policy;
const scriptUrl = () => (globalThis.trustedTypes ? (policy ??= trustedTypes.createPolicy('plausch-sw', { createScriptURL: () => '/sw.js' })).createScriptURL('') : '/sw.js');
export const supported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const bytes = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

export async function enable(core) {
  if (!core.vapid) throw new Error('offline');
  await navigator.serviceWorker.register(scriptUrl());
  const reg = await navigator.serviceWorker.ready, key = bytes(core.vapid);
  let sub = await reg.pushManager.getSubscription();
  const same = sub?.options.applicationServerKey && String(new Uint8Array(sub.options.applicationServerKey)) === String(key);
  if (sub && !same) { await sub.unsubscribe(); sub = null; }
  sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  const r = await core.ask('push', { sub: sub.toJSON() });
  if (!r.ok) throw new Error(r.err);
}
export async function disable(core) {
  await core?.ask('push', { sub: null });
  const reg = await navigator.serviceWorker?.getRegistration();
  await (await reg?.pushManager.getSubscription())?.unsubscribe();
}
export async function notify() {
  const reg = await navigator.serviceWorker?.getRegistration();
  await reg?.showNotification('Plausch', { body: 'Neue Nachricht', tag: 'plausch', icon: '/icon-512.png' });
}
