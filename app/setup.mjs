#!/usr/bin/env node
// Lend a folder from your own Box: node setup.mjs Sam
// Makes two computers in your own Fly account, or updates them, checks that Box is connected, and opens your lending page. Safe to run again. It never sees a login.
import fs from 'node:fs'; import path from 'node:path'; import {createHash} from 'node:crypto'; import {fileURLToPath} from 'node:url';
import {flyDriver,parseSpritesList,runCommand} from './fly.mjs'; import {bookOnFly,createDesk} from './desk.mjs';
const here=path.dirname(fileURLToPath(import.meta.url)), stop=m=>Object.assign(new Error(m),{plain:true});
// Everything a program needs to run, found by following its own imports. The helper's computer gets only its own files.
export function needs(...start){const seen=new Set(),todo=[...start];while(todo.length){const f=todo.pop();if(seen.has(f))continue;seen.add(f);if(!f.endsWith('.mjs'))continue;const t=fs.readFileSync(path.join(here,f),'utf8');for(const m of t.matchAll(/(?:from |import |import\(|new URL\()'\.\/([\w./-]+)'/g))todo.push(m[1]);if(f==='assets.mjs')for(const m of t.matchAll(/'\/([\w./-]+\.(?:css|js|woff2))'/g))todo.push(m[1])}return [...seen].sort()}
const print=files=>files.reduce((h,f)=>h.update(f+'\0').update(fs.readFileSync(path.join(here,f))),createHash('sha256')).digest('hex').slice(0,16);
export async function setup(me,{run=runCommand,say=console.log}={}){
  const slug=String(me||'').normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'').slice(0,20).replace(/-+$/,'');if(!slug)throw stop('Add your first name, for example: node setup.mjs Sam');
  const giver=slug+'-giver',copy=slug+'-copy';
  const fly=async(...a)=>{const r=await run('fly',a);if(r.code)throw stop('Fly said: '+(r.stderr||r.stdout||'no').trim().slice(0,600));return r.stdout},inside=(s,sh)=>fly('sprites','exec','-s',s,'--timeout','90s','--','sh','-c',sh);
  try{await fly('auth','whoami')}catch(e){throw stop(/not found on this computer/.test(e.message)?'Install the Fly command first: https://fly.io/docs/flyctl/install/':'Sign in first: fly auth login')}
  const have=parseSpritesList(await fly('sprites','list','--json'));
  // A computer of that name without our label is somebody else's work, and is left alone.
  for(const n of [giver,copy])if(have.some(s=>s.name===n&&!s.labels.includes(n)))throw stop('You already have a Sprite called '+n+' that this did not make. Use another name.');
  for(const n of [giver,copy])if(!have.some(s=>s.name===n)){say('Making '+n);await fly('sprites','create',n,'--skip-console','--label',n)}
  const send=async(s,files)=>{const by=new Map();for(const f of files){const d=path.posix.dirname(f);by.set(d,[...(by.get(d)||[]),path.join(here,f)])}for(const [d,l] of by)await fly('sprites','file','push','-s',s,'-p',...l,path.posix.join('/home/sprite/app',d)+'/')};
  const service=(s,name,port,env,file)=>inside(s,`mkdir -p ~/data && sprite-env services create ${name} --http-port ${port} --restart always ${env.map(e=>'--env '+e).join(' ')} --env PORT=${port} -- /bin/sh -lc 'cd ~/app && exec node ${file}' >/dev/null && sprite-env services restart ${name} >/dev/null; i=0; while [ $i -lt 30 ]; do curl -s -o /dev/null -m 3 http://127.0.0.1:${port}/ && exit 0; i=$((i+1)); sleep 1; done; echo "${file} did not start" >&2; exit 1`);
  const mine=needs('run-counter.mjs','gifts.mjs'),v=print(mine);
  if((await inside(giver,'cat ~/data/version 2>/dev/null || true')).trim()!==v){say('Setting up '+giver+', which keeps the rules');await send(giver,mine);await service(giver,'counter',8082,['DIR=/home/sprite/data'],'run-counter.mjs');await inside(giver,'echo '+v+' > ~/data/version')}
  const theirs=needs('guest.mjs'),note='hand-me-down '+print(theirs),saved=async()=>JSON.parse(await fly('sprites','checkpoint','list','-s',copy,'--json')||'[]').find(c=>c.comment===note)?.id;
  let checkpoint=await saved();
  if(!checkpoint){say('Setting up '+copy+', which every helper is copied from');await send(copy,theirs);await service(copy,'http',8080,['COUNTER=http://counter--'+giver+'.sprite.internal'],'guest.mjs');await inside(copy,'rm -f ~/.met; sync');await fly('sprites','checkpoint','create','-s',copy,'--comment',note);checkpoint=await saved();if(!checkpoint)throw stop('The checkpoint was not kept. Run this again.')}
  const box=JSON.parse(await inside(giver,"curl -s -m 10 'http://sprite.internal/v1/gateway/list?provider=box'")),of=k=>(Array.isArray(box[k])?box[k]:[]).find(c=>c?.provider==='box');
  const ready=Boolean(of('connections')),shut=of('restricted'),at=u=>{try{const x=new URL(u);return x.protocol==='https:'&&/(^|\.)(fly\.io|sprites\.dev)$/.test(x.hostname)?x.href:''}catch{return ''}};
  const where=at(shut?shut.manage_url:of('available')?.setup_url)||'https://fly.io/dashboard';
  return {me:String(me).trim().slice(0,20),giver,copy,checkpoint,prefix:copy+'-',ready,...(ready?{}:{todo:shut?'Box is connected, but '+giver+' may not use it yet. Allow '+giver+', and no other Sprite, here: '+where:'One step only you can do. Connect Box to Fly here, and allow '+giver+' and no other Sprite: '+where})};
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try{const s=await setup(process.argv[2]);
    if(!s.ready){console.log('\nBoth computers are ready.\n'+s.todo+'\nThen run this again.');process.exit(0)}
    const fly=flyDriver(),desk=createDesk({fly,book:bookOnFly(fly,s.giver),me:s.me,site:'bakery',template:s.copy,checkpoint:s.checkpoint,targetLabel:s.giver,open:true,prefix:s.prefix,jobs:false});
    desk.on('error',e=>{console.error(e.code==='EADDRINUSE'?'Your lending page is already open, or another program uses that port. Set PORT to another number.':e.message);process.exit(1)});
    desk.listen(Number(process.env.PORT||4190),'127.0.0.1',()=>console.log('\nLend a folder: http://127.0.0.1:'+desk.address().port+'\nOnly this computer can open that page. Keep this window open while you use it.'));
  }catch(e){console.error(e.plain?e.message:'Something went wrong: '+e.message);process.exit(1)}
}
