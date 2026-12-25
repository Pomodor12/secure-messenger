'use strict';
// Accept a copy-pasted provider URL without allowing pg URI options to
// replace our explicit certificate verification configuration.
function databaseConfig(env) {
  let url;
  try {
    url=new URL(env.DATABASE_URL || '');
    if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname ||
        !url.username || !url.password || url.pathname.length < 2 || url.hash) throw Error();
  } catch {throw Error('DATABASE_URL must reference the intended PostgreSQL database');}
  const mode=env.PG_TLS_MODE || (env.NODE_ENV==='production'?'verify-full':'private-network');
  if (!['verify-full','private-network'].includes(mode)) throw Error('PG_TLS_MODE must be verify-full or private-network');
  const seen=new Set();
  for (const [k,v] of url.searchParams) {
    if (seen.has(k)) throw Error('Duplicate database URI option');
    seen.add(k);
    if (mode === 'verify-full' && ((k === 'sslmode' && ['require','verify-full'].includes(v)) ||
       (k === 'channel_binding' && v === 'require'))) continue;
    throw Error('Unsupported or unsafe database URI option; use explicit PG_TLS_MODE');
  }
  url.search='';
  const ca=env.PG_TLS_CA;
  if (ca && !ca.includes('-----BEGIN CERTIFICATE-----')) throw Error('PG_TLS_CA must contain a PEM CA certificate');
  return {
    connectionString:url.toString(),
    ssl: mode==='private-network'?false:{rejectUnauthorized:true,...(ca?{ca}:{})},
    enableChannelBinding:mode==='verify-full',
    max:5,
    connectionTimeoutMillis:10000,
    idleTimeoutMillis:10000,
  };
}
module.exports={databaseConfig};
