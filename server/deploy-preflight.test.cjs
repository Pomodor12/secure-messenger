'use strict';
const assert = require('node:assert/strict');
const { validate } = require('./deploy-preflight.cjs');
const { publicKey, privateKey } = require('web-push').generateVAPIDKeys();
const env = { DATABASE_URL:'postgres://test:dummy@db.local/test', JWT_SECRET:'x'.repeat(64), ENCRYPTION_KEY:'a'.repeat(64), VAPID_PUBLIC_KEY:publicKey, VAPID_PRIVATE_KEY:privateKey, ALLOWED_ORIGINS:'https://test.example', PG_TLS_MODE:'verify-full' };
assert.deepEqual(validate(env), []);
assert(validate({}).length >= 5);
assert(validate({...env, DATABASE_URL:env.DATABASE_URL+'?sslmode=disable'}).length);
assert(validate({...env, ALLOWED_ORIGINS:'http://test.example'}).length);
assert(validate({...env, ENCRYPTION_KEY:'bad'}).length);
const { databaseConfig }=require('./database-config.cjs');
const {Client}=require('pg');
const neonUrl='postgresql://test:dummy@ep-example.neon.tech/frogy?sslmode=require&channel_binding=require';
const neonEnv={...env,DATABASE_URL:neonUrl};
assert.deepEqual(validate(neonEnv),[]);
const config=databaseConfig(neonEnv);
assert.equal(config.connectionString,'postgresql://test:dummy@ep-example.neon.tech/frogy');
assert.equal(config.ssl.rejectUnauthorized,true);
assert.equal(config.enableChannelBinding,true);
const client=new Client(config);
assert.equal(client.connectionParameters.ssl.rejectUnauthorized,true);
assert.equal(client.enableChannelBinding,true);
for(const q of ['sslmode=disable','sslmode=no-verify','sslmode=require&sslmode=disable','ssl=false','sslrootcert=/tmp/file','host=other.test','channel_binding=disable']){
 assert(validate({...env,DATABASE_URL:env.DATABASE_URL+'?'+q}).length);
}
assert(validate({...neonEnv,PG_TLS_MODE:'private-network'}).length);
console.log('PASS production configuration and Neon URL/TLS checks (synthetic secrets)');
