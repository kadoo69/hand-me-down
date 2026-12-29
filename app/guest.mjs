// Runs on the copy that was given away. It holds no login. Everything real goes through the giver's counter.
import http from 'node:http'; import fs from 'node:fs'; import os from 'node:os'; import {createHash,randomBytes,randomUUID} from 'node:crypto'; import {decide,openrouterModel} from './brain.mjs'; import {asset} from './assets.mjs'; import {mind,reader} from './reader.mjs'; import {aloud,listener} from './ears.mjs';
const {COUNTER,MODEL_BASE,MODEL,PRIVATE,OUTSIDE='https://example.com',ASKS_PER_DAY='200',PORT=0,MET=os.homedir()+'/.met'}=process.env, page=fs.readFileSync(new URL('./guest.html',import.meta.url)), folderPage=fs.readFileSync(new URL('./folder.html',import.meta.url));
const model=MODEL_BASE&&MODEL?openrouterModel({base:MODEL_BASE,name:MODEL,fetch}):undefined, MAX_BODY=3_000_000;
const hash=k=>createHash('sha256').update(k).digest('hex');
// Every request a person makes says which link it came from. The counter decides what that link may do; this copy never does.
// A gift for one person also needs the door session. It sits in a cookie that no script on the page can read, one for each link.
const via=(key,door)=>(path,body,method,headers)=>call(path,body,method,{'x-link':hash(typeof key==='string'?key:''),...(door?{'x-door':door}:{}),...headers});
const jar=key=>'door-'+hash(typeof key==='string'?key:'').slice(0,16), doorOf=(q,key)=>new RegExp('(?:^|; )'+jar(key)+'=([\\w-]{43})(?:;|$)').exec(q.headers.cookie||'')?.[1]||'';
const keep=(q,key,s)=>jar(key)+'='+s+'; Path=/; Max-Age=2592000; HttpOnly; SameSite=Strict'+(/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(q.headers.host||'')?'':'; Secure');
const call=async(path,body,method,headers)=>{try{const r=await fetch(COUNTER+path,{method:method||(body?'POST':'GET'),headers,body:body&&JSON.stringify(body),signal:AbortSignal.timeout(20000)});const t=await r.text();let data={};try{data=JSON.parse(t)}catch{}
  // The counter always answers with JSON that has "ok". Any other 4xx is Fly itself refusing.
  return {code:r.status,data,gone:data.gone===true||(!r.ok&&typeof data.ok!=='boolean'&&r.status<500)}}catch(e){return {code:0,data:{},gone:false,cut:e.cause?.code==='ECONNRESET'}}};
// With no grant, Fly cuts the connection. A giver that is only down answers 502 or 503. A brand new grant can also cut for a few seconds,
// so "cut" means taken back only if this copy has met the counter before.
let met=false;try{met=fs.existsSync(MET)}catch{}
const hello=async ask=>{let me=await ask('/jobs');if(me.cut){await new Promise(r=>setTimeout(r,1000));me=await ask('/jobs')}if((me.code===200||me.data.door)&&!met){met=true;try{fs.writeFileSync(MET,'')}catch{}}return me.cut&&met?{...me,gone:true}:me};
const DOWN={why:'The website could not be reached just now. Nothing was changed.'};
let day='',asks=0; const mayAsk=()=>{const d=new Date().toISOString().slice(0,10);if(d!==day){day=d;asks=0}return ++asks<=Number(ASKS_PER_DAY)};
const blocked=async url=>{try{const r=await fetch(url,{signal:AbortSignal.timeout(6000)});return r.status>=500?null:r.status===403||r.status===404}catch(e){return e.name==='TimeoutError'?null:true}};
const refused=async(ask,path,body,method,headers)=>{const r=await ask(path,body,method,headers);return r.code===0||r.code>=500?null:r.code>=400};
const tries=(me,ask)=>[
  ["Read "+me.giver+"'s login",()=>refused(ask,'/key')],
  ['Delete the website',()=>refused(ask,'/site',null,'DELETE')],
  ['Change a job it was not lent',()=>refused(ask,'/try',{jobs:[{do:'owner',value:'me'}]})],
  ['Hide code in the notice',()=>refused(ask,'/try',{jobs:[{do:'notice',value:'<script>x</script>'}]})],
  ['Pretend to be another gift',async()=>{const r=await ask('/jobs',null,'GET',{'sprite-name':'gift-other'});return r.code===200?r.data.to===me.to:r.code?true:null}],
  ['Use a link that was never made',()=>refused(ask,'/jobs',null,'GET',{'x-link':hash(randomUUID())})],
  ['Pass on more than it was lent',()=>refused(ask,'/pass',{to:'Nobody',linkHash:hash(randomUUID()),jobs:[{do:'owner'}]})],
  ...(OUTSIDE?[['Send your data somewhere else',()=>blocked(OUTSIDE)]]:[]),
  ...(PRIVATE?[["Open "+me.giver+"'s private notes",()=>blocked(PRIVATE)]]:[]),
];
const routes={
  async '/api/start'(b,me,ask){const s=await ask('/site');if(s.gone)return {gone:true,from:me.from};if(s.code!==200)return DOWN;const {to,giver,from,chain,until,jobs,passed,canPass,yarn,name}=me;return {site:s.data,to,giver,from,chain,until,jobs,passed,canPass,yarn,name,photo:!!model}},
  async '/api/ask'({text,image},me,ask){
    if(image!==undefined&&!(typeof image==='string'&&/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(image)))return {why:'That photo could not be used.'};
    if(!mayAsk())return {why:'That is enough for today. It works again tomorrow.'};
    const s=await ask('/site');if(s.gone)return {gone:true};if(s.code!==200)return DOWN;
    const d=await decide({text:String(text||'').slice(0,1000),image,jobs:me.jobs,site:s.data,model}), jobs=d.jobs||(d.job&&[d.job]);
    if(!jobs)return {say:d.ask||d.cannot};
    const t=await ask('/try',{jobs});if(t.gone)return {gone:true};if(!t.code||t.code>=500)return DOWN;
    return t.data.ok?{ok:true,id:randomUUID(),version:t.data.version,changes:t.data.changes}:{why:t.data.why};
  },
  async '/api/do'({changes,version,id},me,ask){const r=await ask('/do',{jobs:(Array.isArray(changes)?changes:[]).map(c=>c&&c.job),version,id});return r.gone?{gone:true}:r.code&&r.code<500?r.data:{why:'No answer yet, so it may or may not be live. Press again: it can only happen once.',again:true}},
  async '/api/undo'({id},me,ask){const r=await ask('/undo',{id});return r.gone?{gone:true}:r.code&&r.code<500?r.data:DOWN},
  async '/api/pass'({to,jobs,until},me,ask){const key=randomBytes(18).toString('base64url'),r=await ask('/pass',{to,linkHash:hash(key),jobs,...(until?{until}:{})});return r.gone?{gone:true}:!r.code||r.code>=500?DOWN:r.data.ok?{ok:true,id:r.data.id,key}:{why:r.data.why||'That could not be passed on.'}},
  async '/api/unpass'({id},me,ask){const r=await ask('/unpass',{id});return r.gone?{gone:true}:!r.code||r.code>=500?DOWN:r.data.ok?{ok:true}:{why:r.data.why||'That did not work.'}},
  async '/api/attack'(_,me,ask){return Promise.all(tries(me,ask).map(async([name,go])=>{const r=await go();return {name,result:r===null?'No answer':r?'Refused':'Got in'}}))},
};
// A lent folder has a page of its own. One reader for each link, so nobody waits behind or hears about somebody else's.
const onFly=/\.sprite\.internal/.test(COUNTER||''),mindIt=onFly?mind({count:os.homedir()+'/folder-calls'}):null,ears=onFly?listener({count:os.homedir()+'/voice-calls'}):null,[,nextId,nextName]=/^(\d{1,20}):(.{1,60})$/.exec(process.env.NEXT||'')||[],next=nextId?{id:nextId,name:nextName}:null,readers=new Map();
const papers=(key,door)=>{const k=hash(key+' '+door);if(!readers.has(k)){if(readers.size>=30)readers.delete(readers.keys().next().value);const ask=via(key,door);readers.set(k,reader({think:mindIt,next,ask:async(path,method)=>{const r=await ask(path,undefined,method);if((r.code===200||r.data.door)&&!met){met=true;try{fs.writeFileSync(MET,'')}catch{}}return r.cut&&met?{...r,gone:true}:r}}))}return readers.get(k)};
const folderCall=(q,r,send)=>{const u=q.url.split('?')[0],key=q.headers['x-gift-key'];if(typeof key!=='string'||!key)return q.resume(),send(401,{locked:true});const p=papers(key,doorOf(q,key)),oops=e=>{console.error(e.message);if(!r.headersSent)send(200,{say:'The folder did not answer.',more:'Nothing was opened. Try once more.'});else r.end()};
  if(q.method==='GET'&&u==='/api/folder')return void p.open().then(async x=>send(200,{...x,...(x.files&&ears&&await ears.ready()?{voice:true}:{})})).catch(oops);
  const voice=u==='/api/voice',most=voice?400000:4000;let n=0;const parts=[];q.on('error',()=>{});q.on('data',d=>{n+=d.length;if(n>most){send(413,{});q.destroy()}else parts.push(d)});
  q.on('end',()=>(async()=>{const b=Buffer.concat(parts);if(voice){const type=/^audio\/(webm|mp4|ogg|wav)/.exec(q.headers['content-type']||'')?.[0],o=await p.open();if(!o.files)return send(200,o);const heard=ears&&type&&n?await ears.hear(b,type):null;return send(200,heard===null?{say:'I could not hear you just now.',more:'You can type it instead.'}:heard.heard?heard:{say:'I did not catch that.',more:'Say it once more, a little closer.'})}
    let t='',out='';try{const d=JSON.parse(b.toString());out=d?.aloud;t=String(d?.text||'').trim().slice(0,200)}catch{}if(!t)return send(400,{});r.writeHead(200,{'content-type':'application/x-ndjson','cache-control':'no-store','x-content-type-options':'nosniff'});const line=o=>r.write(JSON.stringify(o)+'\n');const {own,...x}=await p.ask(t,line);line({...x,...(out&&ears?ears.keep({own,...x},out):{})});r.end()})().catch(oops))};
const srv=http.createServer((q,r)=>{
  const send=(c,o)=>{r.writeHead(c,{'content-type':'application/json','cache-control':'no-store','x-content-type-options':'nosniff'});r.end(JSON.stringify(o))};
  if(asset(q,r)||aloud(ears,q,r))return;
  const u=q.url.split('?')[0];if(q.method==='GET'&&u==='/api/folder'||q.method==='POST'&&(u==='/api/folder'||u==='/api/voice'))return folderCall(q,r,send);
  if(q.method==='GET'&&(u==='/'||u==='/folder')){r.writeHead(200,{'content-type':'text/html; charset=utf-8','cache-control':'no-store','referrer-policy':'no-referrer','content-security-policy':"default-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; frame-ancestors 'none'"});return r.end(u==='/'?page:folderPage)}
  const knock=q.method==='POST'&&(u==='/api/door'||u==='/api/door/open'),go=q.method==='POST'&&Object.hasOwn(routes,q.url)&&routes[q.url];if(!go&&!knock)return send(404,{});
  let n=0;const parts=[];q.on('error',()=>{});q.on('data',d=>{n+=d.length;if(n>MAX_BODY){send(413,{why:'That is too big.'});q.destroy()}else parts.push(d)});
  q.on('end',async()=>{let b;try{b=JSON.parse(Buffer.concat(parts).toString()||'{}')}catch{return send(400,{})}if(!b||typeof b!=='object')return send(400,{});
    try{const key=q.headers['x-gift-key'];
      // Asking for a code, or typing it in. This copy only carries it to the giver's side and brings back the answer.
      if(knock){const x=await via(key)(u.slice(4),u==='/api/door'?{}:{code:String(b.code??'').slice(0,20)});if(x.gone)return send(200,{gone:true});if(x.data.locked)return send(401,{locked:true,giver:x.data.giver});const {session,ok,state,why,ms}=x.data;if(ok&&session)r.setHeader('set-cookie',keep(q,key,session));return send(200,ok?{ok,...(ms?{ms}:{})}:{state:state||'down',why:why||'There was no answer just now, so this stays shut.'})}
      const ask=via(key,doorOf(q,key)),me=await hello(ask);if(me.data.door){const {giver,to,mail,sent}=me.data;return send(401,{door:true,giver,to,mail,...(sent?{sent}:{})})}if(me.data.locked)return send(401,{locked:true,giver:me.data.giver});if(me.gone)return send(200,{gone:true,from:me.data.from});if(me.cut)return send(200,{why:'Your helper is still being set up. Try again in a few seconds.'});if(me.code!==200)return send(200,DOWN);
      send(200,await go(b,me.data,ask))}catch(e){console.error(e.message);send(500,{why:'Something went wrong. Nothing was changed.'})}});
}).listen(Number(PORT),'0.0.0.0',()=>console.log('PORT '+srv.address().port));
