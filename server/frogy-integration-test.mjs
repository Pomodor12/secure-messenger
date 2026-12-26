import {randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
const require=createRequire(import.meta.url);
const {io}=require('../client/node_modules/socket.io-client');
const webpush=require('../server/node_modules/web-push');
const {publicKey,privateKey}=webpush.generateVAPIDKeys();
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const databaseUrl=process.env.FROGY_TEST_DATABASE_URL;
if (!databaseUrl || process.env.FROGY_TEST_DISPOSABLE !== 'yes') throw Error('Provide FROGY_TEST_DATABASE_URL and FROGY_TEST_DISPOSABLE=yes for a disposable database');
const url=new URL(databaseUrl);
assert(['127.0.0.1','localhost','[::1]'].includes(url.hostname),'Test database must be local');
const port=process.env.FROGY_TEST_PORT||'34091';
const env={...process.env,NODE_ENV:'production',PORT:port,DATABASE_URL:databaseUrl,PG_TLS_MODE:'private-network',JWT_SECRET:'test-'.repeat(12),ENCRYPTION_KEY:'a'.repeat(64),VAPID_PUBLIC_KEY:publicKey,VAPID_PRIVATE_KEY:privateKey,ALLOWED_ORIGINS:'https://test.example'};
if (process.env.FROGY_TEST_KEY_MODE==='master') {
  env.FROGY_MASTER_KEY='b'.repeat(64);
  for(const name of ['JWT_SECRET','ENCRYPTION_KEY','VAPID_PUBLIC_KEY','VAPID_PRIVATE_KEY']) delete env[name];
}
const base='http://127.0.0.1:'+port;
let app;const sockets=[];
async function start(){
 app=spawn(process.execPath,['--require','./server/deploy-preflight.cjs','server/index.js'],{cwd:root,env,stdio:['ignore','pipe','pipe']});
 app.stderr.on('data',d=>process.stderr.write(d)); 
 for(let i=0;i<100;i++){try{if((await fetch(base+'/health')).ok)return}catch{}await delay(100)}
 throw Error('server not ready');
}
async function stop(){if(app){const exited=new Promise(r=>app.once('exit',r));app.kill('SIGTERM');await exited;app=null}}
async function json(url,token,body,method='POST'){const r=await fetch(base+url,{method,headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},...(body?{body:JSON.stringify(body)}:{})});return [r.status,await r.json()]}
async function reg(username){const [s,d]=await json('/api/auth/register',null,{username,password:'synthetic-pass-12345'});assert.equal(s,200);return d}
async function connect(token){const s=io(base,{auth:{token},transports:['websocket'],extraHeaders:{Origin:'https://test.example'}});sockets.push(s);await new Promise((resolve,reject)=>{const t=setTimeout(()=>reject(Error('socket timeout')),5000);s.once('connect',()=>{clearTimeout(t);resolve()});s.once('connect_error',e=>{clearTimeout(t);reject(e)});});return s}
try{
 await start();
 const home=await fetch(base),html=await home.text();
 assert(home.ok && html.includes('FROGy'));
 const csp=home.headers.get('content-security-policy');
 assert(csp.includes("script-src 'self';") && csp.includes("script-src-attr 'none'"));
 assert(!csp.includes('unsafe-eval') && !csp.includes('cdn.tailwindcss.com'));
 assert(!html.includes('cdn.tailwindcss.com') && !/<script>(.*?)<\/script>/is.test(html));
 const cssPath=html.match(/<link href="(\/static\/css\/[^"]+)" rel="stylesheet"/)?.[1];
 assert(cssPath,'Expected locally compiled CSS');
 const cssRes=await fetch(base+cssPath),css=await cssRes.text();
 assert(cssRes.ok && cssRes.headers.get('content-type').includes('text/css'));
 for(const marker of ['.bg-primary-600','.bg-dark-950','.h-dvh','.animate-slide-in']) assert(css.includes(marker),marker);

 const suffix=randomUUID().slice(0,8);
 const [a,b,c]=await Promise.all(['alice_test','bob_test','carol_test'].map(name=>reg(name+'_'+suffix)));
 // Invalid types and bcrypt's UTF-8 limit must fail before expensive hashing.
 for (const body of [{username:{},password:'synthetic-pass-12345'},{username:'test_'+suffix,password:{}},{username:'test_'+suffix,password:'я'.repeat(37)}]) {
   assert.equal((await json('/api/auth/register',null,body))[0],400);
 }
 const login = {login:a.user.username,password:'synthetic-pass-12345'};
 const invalid = await json('/api/auth/login',null,{...login,password:'incorrect-pass'});
 const absent = await json('/api/auth/login',null,{...login,login:'unknown_'+suffix,password:'incorrect-pass'});
 assert.equal(invalid[0],400);assert.deepEqual(invalid,absent);
 assert.equal((await json('/api/auth/login',null,{...login,password:[]}))[0],400);
 assert.equal((await json('/api/auth/login',null,login))[0],200);
 const simultaneous=await Promise.all(Array.from({length:6},()=>json('/api/auth/login',null,login)));
 assert(simultaneous.some(([status])=>status===429));assert(simultaneous.some(([status])=>status===200));
 assert(simultaneous.every(([status])=>[200,429].includes(status)));
 assert.equal((await json('/api/auth/login',null,login))[0],200); // gate released
 const [,beforeChats]=await json('/api/chats',a.token,null,'GET');
 assert.equal((await json('/api/chats',a.token,{name:'Invalid',isGroup:true,memberIds:[b.user.id,2147483647]}))[0],400);
 assert.equal((await json('/api/chats',a.token,{isGroup:false,memberIds:[b.user.id,c.user.id]}))[0],400);
 assert.equal((await json('/api/chats',a.token,{isGroup:true,memberIds:[{}]}))[0],400);
 const [,afterChats]=await json('/api/chats',a.token,null,'GET');
 assert.deepEqual(afterChats,beforeChats);
 const [sAB,ab]=await json('/api/chats',a.token,{memberIds:[b.user.id],isGroup:false});assert.equal(sAB,200);
 const [sBC,bc]=await json('/api/chats',b.token,{memberIds:[c.user.id],isGroup:false});assert.equal(sBC,200);
 const as=await connect(a.token),bs=await connect(b.token),cs=await connect(c.token);
 const ack=(sock,data)=>new Promise((resolve,reject)=>sock.timeout(4000).emit('send_message',data,(err,res)=>err?reject(err):resolve(res)));
 as.emit('join_chat',ab.id);bs.emit('join_chat',ab.id);bs.emit('join_chat',bc.id);await delay(100);
 const incoming=new Promise((res,rej)=>{const t=setTimeout(()=>rej(Error('no message')),5000);bs.once('new_message',d=>{clearTimeout(t);res(d)})});
 const payload={chatId:ab.id,content:'fixture one',clientMessageId:randomUUID()};
 const sent=await ack(as,payload);assert.equal(sent.ok,true);const m=await incoming;assert.equal(m.content,'fixture one');assert(!('content_encrypted' in m));
 const duplicate=await ack(as,payload);assert.equal(duplicate.ok,true);assert.equal(duplicate.id,m.id);assert.equal(duplicate.duplicate,true);
 const [denied]=await json('/api/chats/'+ab.id+'/messages',c.token,null,'GET');assert.equal(denied,403);
 bs.emit('send_message',{chatId:bc.id,content:'invalid reply',replyTo:m.id});await delay(150);
 const [histStatus,bcHist]=await json('/api/chats/'+bc.id+'/messages',b.token,null,'GET');assert.equal(histStatus,200);assert.equal(bcHist.length,0);
 const [h1,hist]=await json('/api/chats/'+ab.id+'/messages',a.token,null,'GET');assert.equal(h1,200);assert.equal(hist[0].content,'fixture one');
 assert.equal(hist.length,1);
 // Concurrent toggles must preserve both users, including same emoji.
 const reactionUrl='/api/chats/'+ab.id+'/messages/'+m.id+'/reactions';
 const both=await Promise.all([json(reactionUrl,a.token,{emoji:'👍'}),json(reactionUrl,b.token,{emoji:'👍'})]);
 assert(both.every(([status])=>status===200));
 assert.deepEqual(both.map(([,r])=>r.reaction_revision).sort(),[1,2]);
 const [,reactHist]=await json('/api/chats/'+ab.id+'/messages',a.token,null,'GET');
 assert.deepEqual(JSON.parse(reactHist[0].reactions)['👍'].sort(),[String(a.user.id),String(b.user.id)].sort());
 assert.equal(reactHist[0].reaction_revision,2);
 assert.equal((await json(reactionUrl,c.token,{emoji:'🔥'}))[0],403);
 const [gs,group]=await json('/api/chats',a.token,{name:'Fixture',memberIds:[b.user.id,c.user.id],isGroup:true});assert.equal(gs,200);
 cs.emit('join_chat',group.id);
 let leaked=false; const leak=d=>{if(d.chat_id===group.id)leaked=true}; cs.on('new_message',leak);
 const [removed]=await json('/api/chats/'+group.id+'/members/'+c.user.id,a.token,null,'DELETE');assert.equal(removed,200);
 // Invalid invite batch is all-or-nothing, removed account remains excluded.
 const inviteUrl='/api/chats/'+group.id+'/members';
 assert.equal((await json(inviteUrl,a.token,{userIds:[c.user.id,2147483647]}))[0],400);
 const [,members]=await json(inviteUrl,a.token,null,'GET');
 assert(!members.some(u=>u.id===c.user.id));
 assert.equal((await json(inviteUrl,b.token,{userIds:[c.user.id]}))[0],403);
 const postRemoval=await ack(as,{chatId:group.id,content:'after removal',clientMessageId:randomUUID()});assert.equal(postRemoval.ok,true);
 const rejected=await ack(cs,{chatId:group.id,content:'unauthorized',clientMessageId:randomUUID()});assert.equal(rejected.ok,false);
 let typing=false; const watch=d=>{if(d.chatId===group.id && d.userId===c.user.id)typing=true};as.on('user_typing',watch);cs.emit('typing',{chatId:group.id});await delay(200);
 assert.equal(leaked,false);assert.equal(typing,false);
 const [forbidden]=await json('/api/chats/'+group.id+'/messages',c.token,null,'GET');assert.equal(forbidden,403);
 const [badPush]=await json('/api/push/subscribe',a.token,{endpoint:'http://127.0.0.1/',p256dh:'abc',auth:'abc'});assert.equal(badPush,400);
 const deniedCors=await fetch(base+'/health',{headers:{Origin:'https://unexpected.example'}});assert(!deniedCors.headers.has('access-control-allow-origin'));
 sockets.forEach(s=>s.close());await stop();await start();
 const [h2,restored]=await json('/api/chats/'+ab.id+'/messages',a.token,null,'GET');assert.equal(h2,200);assert.equal(restored[0].content,'fixture one');assert.equal(restored[0].reaction_revision,2);
 for(let n=0;n<20;n++) assert.equal((await json('/api/auth/login',null,{login:'bad',password:[]}))[0],400);
 assert.equal((await json('/api/auth/login',null,{login:'bad',password:[]}))[0],429);
 assert((await fetch(base+'/health')).ok);
 console.log('PASS: transactional create/invite, concurrent reaction toggle, production preflight, frontend, PostgreSQL, registration, malformed auth, generic failed login, concurrent auth capacity, JWT, Socket.IO chat, idempotent retry, current membership after removal, typing isolation, push validation, unauthorized history/replies, CORS, history/JWT after restart');
}finally{sockets.forEach(s=>s.close());await stop()}
