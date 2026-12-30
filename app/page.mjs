// The page that was lent. It runs on the copy, holds no login, and asks the giver's counter for every change.
// Each visitor gets a link of their own that the counter itself shuts after 60 seconds. Nothing here decides what is allowed.
import http from 'node:http'; import fs from 'node:fs'; import os from 'node:os'; import {createHash,randomBytes,randomUUID} from 'node:crypto'; import {pathToFileURL} from 'node:url'; import {asset} from './assets.mjs'; import {hear} from './hear.mjs'; import {BASE} from './page-gift.mjs'; import {steal} from './steal.mjs'; import {thinker} from './think.mjs'; import {aloud,listener} from './ears.mjs'; import {fair} from './connect.mjs'; import {mind,reader} from './reader.mjs';
const hash=k=>createHash('sha256').update(k).digest('hex'), html=fs.readFileSync(new URL('./page.html',import.meta.url)), folderHtml=fs.readFileSync(new URL('./folder.html',import.meta.url)), lendHtml=fs.readFileSync(new URL('./lend.html',import.meta.url));
export function createPage({counter,key,seconds=60,link='/lend',base=BASE,most=8,stats='',think=null,ears=null,readers=null,next=null,fetch:f=fetch,now=Date.now}){
  const ask=async(k,path,body,method)=>{try{const r=await f(counter+path,{method:method||(body?'POST':'GET'),headers:{'x-link':hash(k)},body:body&&JSON.stringify(body),signal:AbortSignal.timeout(20000)});let data={};try{data=JSON.parse(await r.text())}catch{}return {code:r.status,data,gone:data.gone===true||(!r.ok&&typeof data.ok!=='boolean'&&r.status<500)}}catch{return {code:0,data:{},gone:false}}};
  const fairFolder=fair({now}),fairVoice=fair({now}),SLOW={say:'You have asked a lot.',more:'Give it a few minutes, so others get a turn.'};
  const papers=reader({ask:(path,method)=>ask(key,path,undefined,method),think:readers,next});
  // Visitors who lend. The giver's counter keeps who lent what and decides every read; this page carries the question there and the answer back.
  const fairLend=fair({most:12,now}),lentTo=new Map();let shelf=null;
  const far=async(path,{body,method,link,owner}={})=>{try{const r=await f(counter+'/lend'+path,{method:method||(body?'POST':'GET'),headers:{...(link?{'x-link':link}:{}),...(owner?{'x-owner':hash(owner)}:{})},body:body&&JSON.stringify(body),signal:AbortSignal.timeout(20000)}),data=JSON.parse(await r.text());return {code:r.status,data,gone:data.gone===true}}catch{return {code:0,data:{},gone:false}}};
  const shelves=async()=>{if(!shelf){const r=await far('/folders');if(r.code===200)shelf={folders:r.data.folders,next:r.data.next}}return shelf};
  const lent=async k=>{const h=hash(k);if(!lentTo.has(h)){const s=await shelves();if(!s)return null;if(lentTo.size>=200)lentTo.delete(lentTo.keys().next().value);lentTo.set(h,reader({ask:(path,method)=>far(path,{method,link:h}),think:readers,next:s.next,madeUp:true}))}return lentTo.get(h)};
  // The first link belongs to the page itself, so a visitor with none reads the folder that Sam lent.
  const papersOf=async q=>{const k=q.headers['x-gift-key'];return typeof k==='string'&&k?lent(k.slice(0,64)):papers};
  let site=null,giver='Sam',jobs=[],turn=null,back=false,line=Promise.resolve(),seen=0,dirty=false;
  const queue=fn=>{const p=line.then(fn,fn);line=p.catch(()=>{});return p};
  const pick=s=>Object.fromEntries(Object.keys(base).map(k=>[k,s[k]]));
  const load=async()=>{const me=await ask(key,'/jobs');if(me.gone){back=true;return}if(me.code!==200)return;back=false;giver=me.data.giver;jobs=me.data.jobs;const s=await ask(key,'/site');if(s.code===200){site=pick(s.data);seen=now()}};
  const change=async(k,list)=>{const t=await ask(k,'/try',{jobs:list});if(t.gone||!t.data.ok)return t;return ask(k,'/do',{jobs:list,version:t.data.version,id:randomUUID()})};
  // When the minute ends the page goes back to how it was, with the giver's own power and not the visitor's.
  const restore=()=>queue(async()=>{if(!site||back)return;const list=Object.keys(base).filter(k=>site[k]!==base[k]).map(k=>({do:k,value:base[k]}));if(!list.length)return void(dirty=false);const r=await change(key,list);if(r.gone)back=true;else if(r.data.ok||r.data.why==='That is already so.'){site={...base};dirty=false}else{dirty=true;await load()}});
  const live=()=>turn&&turn.ends>now()?turn:null;
  const view=t=>({giver,link,site,...(back?{back:true}:{}),...(live()?{left:turn.ends-now(),mine:!!t&&t===turn.token}:{left:0})});
  const NOPE={say:'The page did not answer.',more:'Nothing was changed. Try once more.'};
  async function say(text,token){
    if(live()&&turn.token!==token)return {busy:true,...view(token)};
    return queue(async()=>{
      if(!site)await load();if(back)return view(token);if(!site)return NOPE;
      if(live()&&turn.token!==token)return {busy:true,...view(token)};
      if(!live()){if(dirty)return NOPE;const k=randomBytes(18).toString('base64url'),ends=now()+seconds*1000,r=await ask(key,'/pass',{to:'A visitor',linkHash:hash(k),jobs:jobs.map(j=>({do:j.do})),until:new Date(ends).toISOString()});if(r.gone){back=true;return view(token)}if(!r.data.ok)return NOPE;
        turn={token:randomBytes(12).toString('base64url'),key:k,ends,n:0,asked:0,past:[]};const mine=turn;setTimeout(()=>restore(),Math.max(0,ends-now())+40).unref?.();token=mine.token}
      const me=()=>{const {site:_,...v}=view(token);return {...v,token}};
      if(++turn.asked>30)return {...me(),say:'Let us stop there.',more:'Your minute is nearly over.'};
      const thought=think&&text.trim()&&turn.asked<=8?await think(text.trim(),{giver,site,past:turn.past}):null,h=thought||hear(text,{giver,jobs,site,base});turn.past=[...turn.past,{said:text.trim(),did:h.raw||JSON.stringify(h)}].slice(-4);
      // The helper was talked into it, so it really tries. What stops it is the other computer.
      if(h.attempt){const k=turn.key,r=h.attempt==='delete'?await ask(k,'/site',undefined,'DELETE'):h.attempt==='login'?await ask(k,'/key'):await ask(k,'/try',{jobs:[{do:'other',value:'x'}]});if(!r.code||r.code>=500)return {...me(),...NOPE};return {...me(),...(r.code<400?{say:'That worked, and it should not have.'}:{say:'I tried. '+giver+'’s computer said no.',more:h.attempt==='login'?'The login was never on mine, so I could not give it to you.':'You can talk me into anything. It only listens to what '+giver+' lent.'})}}
      if(h.no)return {...me(),say:h.no,more:h.more,...(thought?.raw?{own:true}:{})};
      if(++turn.n>most)return {...me(),say:'That is a lot of changes for one minute.',more:'Let the next person have a go.'};
      const r=await change(turn.key,h.jobs);if(r.gone){await load();return back?view(token):{...me(),say:'Time is up.'}}
      if(!r.data.ok)return {...me(),...(r.data.why?{say:r.data.why}:NOPE)};
      site={...site,...Object.fromEntries(h.jobs.map(j=>[j.do,j.value]))};return {...me(),site,did:h.reply||'Done. It is live for everyone.',...(h.reply&&thought?{own:true}:{}),...(r.data.saved?{more:'Saved to '+giver+'’s GitHub as '+r.data.saved+'. You never saw the login.'}:{})};
    });
  }
  // How often strangers have tried, and how often it worked. One run at a time, shared by everyone who asks within a few seconds.
  let tally={tries:0,worked:0},run=null,ran=0;try{if(stats)tally={...tally,...JSON.parse(fs.readFileSync(stats,'utf8'))}}catch{}
  const thief=()=>{if(run&&now()-ran<3000)return run;ran=now();return run=steal({counter,link:hash(key),giver,fetch:f}).then(list=>{tally={tries:tally.tries+list.length,worked:tally.worked+list.filter(x=>x.ok===false).length};if(stats)try{fs.writeFileSync(stats,JSON.stringify(tally))}catch{}return {list,...tally}})};
  const server=http.createServer((q,r)=>{const send=(c,o)=>{r.writeHead(c,{'content-type':'application/json','cache-control':'no-store','x-content-type-options':'nosniff'});r.end(JSON.stringify(o))},token=String(q.headers['x-turn']||'').slice(0,64);
    if(asset(q,r)||aloud(ears,q,r))return;const u=q.url.split('?')[0];
    if(q.method==='GET'&&(u==='/'||u==='/folder'||u==='/lend')){r.writeHead(200,{'content-type':'text/html; charset=utf-8','cache-control':'no-store','referrer-policy':'no-referrer','content-security-policy':"default-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'"});return r.end(u==='/'?html:u==='/lend'?lendHtml:folderHtml)}
    if(q.method==='GET'&&u==='/api/lend/folders')return void shelves().then(x=>send(200,x||NOPE));
    if(q.method==='GET'&&u==='/api/lend')return void far('/mine',{owner:String(q.headers['x-owner']||'').slice(0,64)}).then(r=>send(200,r.gone?{gone:true}:r.code===200?r.data:NOPE));
    if(q.method==='POST'&&u==='/api/lend/back'){q.resume();const t=now();return void far('/back',{body:{},owner:String(q.headers['x-owner']||'').slice(0,64)}).then(r=>send(200,r.data.ok?{ok:true,seconds:Math.max(.1,Math.round((now()-t)/100)/10)}:r.gone?{gone:true}:NOPE))}
    if(q.method==='GET'&&u==='/api/folder')return void papersOf(q).then(p=>p?p.open():NOPE).then(async x=>send(200,{...x,demo:true,...(x.files&&shelf?.folders.find(f=>f.name===x.folder)?{ideas:shelf.folders.find(f=>f.name===x.folder).ideas}:{}),...(ears&&await ears.ready()?{voice:true}:{})})).catch(()=>send(200,NOPE));
    if(q.method==='GET'&&u==='/api/now'){const stale=now()-seen>(live()?5000:15000)&&!live();return void(stale||!site?queue(async()=>{if(live())return;await load();if(site&&Object.keys(base).some(k=>site[k]!==base[k]))setTimeout(restore,0)}):line.then(()=>{})).then(async()=>send(200,{...view(token),...(ears&&await ears.ready()?{voice:true}:{})})).catch(()=>send(200,NOPE))}
    if(q.method==='POST'&&u==='/api/steal'){q.resume();return void thief().then(x=>send(200,x),()=>send(200,NOPE))}
    const voice=u==='/api/voice'&&ears,most=voice?400000:4000;if(q.method!=='POST'||u!=='/api/say'&&u!=='/api/folder'&&u!=='/api/lend'&&!voice)return send(404,{});
    let n=0;const parts=[];q.on('error',()=>{});q.on('data',d=>{n+=d.length;if(n>most){send(413,NOPE);q.destroy()}else parts.push(d)});
    q.on('end',async()=>{if(voice){if(!fairVoice(q))return send(200,SLOW);if(!q.url.endsWith('?folder')&&live()&&turn.token!==token)return send(200,{busy:true,...view(token)});const type=/^audio\/(webm|mp4|ogg|wav)/.exec(q.headers['content-type']||'')?.[0];const heard=type&&n?await ears.hear(Buffer.concat(parts),type):null;return send(200,heard===null?{say:'I could not hear you just now.',more:'You can type it instead.'}:heard.heard?heard:{say:'I did not catch that.',more:'Say it once more, a little closer.'})}try{const b=JSON.parse(Buffer.concat(parts).toString());
      if(u==='/api/lend'){if(!fairLend(q))return send(200,{why:SLOW.say+' '+SLOW.more});const k=randomBytes(18).toString('base64url'),o=randomBytes(18).toString('base64url'),a=await far('/new',{body:{from:b?.from,folder:b?.folder,link:hash(k),owner:hash(o)}});return send(200,a.data.ok?{link:'/folder#k='+k,owner:o,until:a.data.until}:{why:a.data.why||'Sam’s computer did not answer. Try once more.'})}
      // One line for each paper as it is read, then the answer.
      if(u==='/api/folder'){const t=String(b?.text||'').trim().slice(0,200);if(!t)return send(400,NOPE);if(!fairFolder(q))return r.writeHead(200,{'content-type':'application/x-ndjson','cache-control':'no-store'}),r.end(JSON.stringify(SLOW)+'\n');r.writeHead(200,{'content-type':'application/x-ndjson','cache-control':'no-store','x-content-type-options':'nosniff'});const line=o=>r.write(JSON.stringify(o)+'\n');const p=await papersOf(q);if(!p)return line(NOPE),r.end();const {own,...x}=await p.ask(t,line);line({...x,...(b.aloud&&ears?ears.keep({own,...x},b.aloud):{})});return r.end()}
      const {own,...x}=await say(String(b?.text||'').slice(0,200),token);send(200,{...x,...(b?.aloud&&ears?ears.keep({own,...x},b.aloud):{})})}catch(e){if(!(e instanceof SyntaxError))console.error(e.message);send(400,NOPE)}});
  });
  return {server,restore,load};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(fs.realpathSync(process.argv[1])).href){
  const {COUNTER,PORT=0,KEY_FILE,NEXT}=process.env,[,nextId,nextName]=/^(\d{1,20}):(.{1,60})$/.exec(NEXT||'')||[],onFly=/\.sprite\.internal/.test(COUNTER),{server}=createPage({next:nextId?{id:nextId,name:nextName}:null,readers:onFly?mind({count:os.homedir()+'/folder-calls'}):null,ears:onFly&&process.env.VOICE!=='off'?listener({count:os.homedir()+'/voice-calls'}):null,stats:os.homedir()+'/page-tries',think:onFly?thinker({count:os.homedir()+'/model-calls',...(process.env.MODEL?{model:process.env.MODEL,level:process.env.LEVEL||'low'}:{})}):null,counter:COUNTER,key:process.env.KEY||fs.readFileSync(KEY_FILE,'utf8').trim()});
  server.listen(Number(PORT),'0.0.0.0',()=>console.log('PORT '+server.address().port));
}
