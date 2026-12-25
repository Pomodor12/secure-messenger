'use strict';
const crypto=require('node:crypto');
const FIELDS=['JWT_SECRET','ENCRYPTION_KEY','VAPID_PUBLIC_KEY','VAPID_PRIVATE_KEY'];
// Fresh installations may store one high-entropy seed rather than manually
// generating four separate values. Fixed versioned HKDF labels are part of
// the persistence format; never change them or rotate a seed silently.
function resolveSecrets(env) {
  if (!env.FROGY_MASTER_KEY) return env;
  if (!/^[\da-f]{64}$/i.test(env.FROGY_MASTER_KEY)) throw Error('FROGY_MASTER_KEY must be 64 hex characters generated from secure randomness');
  if (FIELDS.some(key=>!!env[key])) throw Error('Do not mix FROGY_MASTER_KEY with individual legacy keys');
  const master=Buffer.from(env.FROGY_MASTER_KEY,'hex');
  const salt=Buffer.from('FROGy deployment keys v1','utf8');
  const derive=(label,len=32)=>Buffer.from(crypto.hkdfSync('sha256',master,salt,Buffer.from(label),len));
  let privateKey,publicKey;
  // Rejection sampling for a valid P-256 scalar using Node/OpenSSL's range check.
  for(let i=0;i<256;i++){
    const candidate=derive('vapid-p256-v1/'+i);
    try {
      const curve=crypto.createECDH('prime256v1');
      curve.setPrivateKey(candidate);
      publicKey=curve.getPublicKey(null,'uncompressed');
      privateKey=candidate;
      break;
    } catch { /* not a valid scalar; try the next domain-separated candidate */ }
  }
  if(!privateKey) throw Error('Unable to derive VAPID key pair');
  return {...env,JWT_SECRET:derive('jwt-hs256-v1',64).toString('hex'),
    ENCRYPTION_KEY:derive('message-aes256gcm-v1').toString('hex'),
    VAPID_PUBLIC_KEY:publicKey.toString('base64url'),VAPID_PRIVATE_KEY:privateKey.toString('base64url')};
}
module.exports={resolveSecrets,FIELDS};
