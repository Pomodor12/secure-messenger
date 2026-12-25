import { API_URL } from '../config';

function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - base64String.length % 4) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; i++) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export async function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return null;
  try {
    const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
    return reg;
  } catch (err) {
    console.error('SW registration failed:', err);
    return null;
  }
}

export async function subscribePush(token) {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) return null;

  try {
    const reg = await registerServiceWorker();
    if (!reg) return null;

    const existing = await reg.pushManager.getSubscription();


    const res = await fetch(`${API_URL}/api/push/vapid-key`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    const { publicKey } = await res.json();
    if (!publicKey) return null;

    const subscription = existing || await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(publicKey)
    });

    const sub = subscription.toJSON();
    const bind = await fetch(`${API_URL}/api/push/subscribe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        endpoint: sub.endpoint,
        p256dh: sub.keys.p256dh,
        auth: sub.keys.auth
      })
    });

    if (!bind.ok) throw new Error('Подписка не сохранена');
    return subscription;
  } catch (err) {
    console.error('Push subscription error:', err);
    return null;
  }
}

export async function unsubscribePush(token) {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) return;
  try {
    const reg = await navigator.serviceWorker.getRegistration('/');
    const sub = await reg?.pushManager.getSubscription();
    if (!sub) return;
    const endpoint=sub.endpoint;
    // Unsubscribe locally first so even an offline logout stops receiving push.
    await sub.unsubscribe();
    await fetch(`${API_URL}/api/push/subscribe`, {
      method: 'DELETE',
      headers: {'Content-Type':'application/json',Authorization:`Bearer ${token}`},
      body: JSON.stringify({endpoint}), signal: AbortSignal.timeout(4000)
    });
  } catch (err) {
    console.error('Push unsubscribe error:', err);
  }
}
