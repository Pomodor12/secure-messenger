'use strict';

function validate(env) {
  const errors = [];
  let url;
  try {
    url = new URL(env.DATABASE_URL || '');
    if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname ||
        !url.username || !url.password || url.pathname.length < 2) throw Error();
    // Prevent node-postgres URL parameters from overriding the strict TLS object.
    if ([...url.searchParams.keys()].some(k => /^ssl/i.test(k))) {
      errors.push('Remove ssl* query parameters from DATABASE_URL; configure PG_TLS_MODE separately');
    }
  } catch { errors.push('DATABASE_URL must reference the intended PostgreSQL database'); }
  if (!env.JWT_SECRET || env.JWT_SECRET.length < 32 || env.JWT_SECRET === 'default_secret_change_me_in_production') {
    errors.push('JWT_SECRET must be a persistent secret of at least 32 characters');
  }
  if (!/^[\da-f]{64}$/i.test(env.ENCRYPTION_KEY || '')) errors.push('ENCRYPTION_KEY must be the persistent 32-byte hex key');
  const validKey = (s,n) => /^[A-Za-z0-9_-]+$/.test(s || '') && Buffer.from(s,'base64url').length === n;
  if (!validKey(env.VAPID_PUBLIC_KEY,65) || !validKey(env.VAPID_PRIVATE_KEY,32)) {
    errors.push('Set the persistent VAPID key pair');
  }
  const origins = (env.ALLOWED_ORIGINS || '').split(',').map(s=>s.trim()).filter(Boolean);
  if (!origins.length || origins.some(s=>{
    try { const u=new URL(s); return u.protocol!=='https:' || u.origin!==s; } catch { return true; }
  })) errors.push('Set ALLOWED_ORIGINS to exact HTTPS origins separated by commas');
  if (!['verify-full','private-network'].includes(env.PG_TLS_MODE || 'verify-full')) {
    errors.push('PG_TLS_MODE must be verify-full or private-network');
  }
  if (env.PG_TLS_CA && !env.PG_TLS_CA.includes('-----BEGIN CERTIFICATE-----')) {
    errors.push('PG_TLS_CA must contain the database CA certificate (PEM)');
  }
  return errors;
}

module.exports={validate};
if (process.env.NODE_ENV==='production') {
  const errors=validate(process.env);
  if(errors.length){console.error('Deployment configuration rejected:\n'+errors.join('\n'));process.exit(1);}
}
