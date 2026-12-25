'use strict';
// Web Push receives a URL supplied by a browser. Never turn it into a generic
// server-side HTTP client. Permit known push-provider DNS names over HTTPS.
const HOSTS = ['fcm.googleapis.com', 'push.services.mozilla.com', 'push.apple.com', 'notify.windows.com'];
function validEndpoint(endpoint) {
  if (typeof endpoint !== 'string' || endpoint.length > 2048) return false;
  try {
    const u = new URL(endpoint);
    return u.protocol === 'https:' && (!u.port || u.port === '443') &&
      !u.username && !u.password && !u.hash &&
      HOSTS.some(host => u.hostname === host || (host !== 'fcm.googleapis.com' && u.hostname.endsWith('.' + host))) &&
      u.pathname.length > 1;
  } catch { return false; }
}
function keyBytes(key, length) {
  if (typeof key !== 'string' || key.length > 100 || !/^[A-Za-z0-9_-]+={0,2}$/.test(key)) return null;
  const bytes = Buffer.from(key, 'base64url');
  return bytes.length === length ? bytes : null;
}
function validSubscription({endpoint, p256dh, auth} = {}) {
  const publicKey = keyBytes(p256dh, 65);
  return validEndpoint(endpoint) && !!publicKey && publicKey[0] === 4 && !!keyBytes(auth, 16);
}
module.exports = {validEndpoint, validSubscription};
