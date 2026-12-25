const assert = require('node:assert/strict');
const {validEndpoint,validSubscription}=require('./push-policy.cjs');
const keys={p256dh:Buffer.concat([Buffer.from([4]),Buffer.alloc(64,7)]).toString('base64url'),auth:Buffer.alloc(16,3).toString('base64url')};
for(const endpoint of ['https://fcm.googleapis.com/fcm/send/test','https://updates.push.services.mozilla.com/wpush/v2/a','https://web.push.apple.com/test']){
  assert(validEndpoint(endpoint));assert(validSubscription({endpoint,...keys}));
}
for(const endpoint of ['http://fcm.googleapis.com/test','https://127.0.0.1/test','https://fcm.googleapis.com.bad.invalid/test','https://x@web.push.apple.com/test','https://web.push.apple.com:444/test','https://web.push.apple.com/test#fragment','https://localhost/test']){
  assert(!validEndpoint(endpoint));assert(!validSubscription({endpoint,...keys}));
}
assert(!validSubscription({endpoint:'https://fcm.googleapis.com/test',p256dh:'abc',auth:keys.auth}));
console.log('PASS push-provider URL and subscription-key validation (offline fixtures)');
