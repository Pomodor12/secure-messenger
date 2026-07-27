const STORAGE_KEY = 'notifications_enabled';

export function isNotificationsSupported() {
  return 'Notification' in window;
}

export function getNotificationsEnabled() {
  try {
    const val = localStorage.getItem(STORAGE_KEY);
    return val === null ? true : val === 'true';
  } catch {
    return true;
  }
}

export function setNotificationsEnabled(enabled) {
  try {
    localStorage.setItem(STORAGE_KEY, String(enabled));
  } catch {}
}

export async function requestNotificationPermission() {
  if (!isNotificationsSupported()) return 'denied';
  if (Notification.permission === 'granted') return 'granted';
  if (Notification.permission === 'denied') return 'denied';
  const result = await Notification.requestPermission();
  return result;
}

export function showNotification({ title, body, icon, tag, onClick }) {
  if (!isNotificationsSupported()) return null;
  if (Notification.permission !== 'granted') return null;
  if (!getNotificationsEnabled()) return null;

  const notification = new Notification(title, {
    body,
    icon: icon || '/favicon.ico',
    tag: tag || 'pigeon-message',
    renotify: true,
    silent: false,
  });

  if (onClick) {
    notification.onclick = (e) => {
      e.preventDefault();
      window.focus();
      onClick();
      notification.close();
    };
  }

  setTimeout(() => notification.close(), 5000);

  return notification;
}
