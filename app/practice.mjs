#!/usr/bin/env node
// The whole product on this computer, with no Fly account. The rules, the pages and the limits are the real ones; only the machines are pretend.
// On Fly each gift is its own Sprite and Fly says which one is calling. Here each gift is its own process with its own private counter address.
import {spawn} from 'node:child_process'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import {fileURLToPath} from 'node:url';
import {createCounter} from './counter.mjs'; import {giftBook} from './gifts.mjs'; import {createDesk} from './desk.mjs'; import {fakeFly,flyDriver,runCommand} from './fly.mjs'; import {createPage} from './page.mjs'; import {BASE,pageGift} from './page-gift.mjs'; import {createHash} from 'node:crypto'; import {createLend} from './lend.mjs'; import {workosCodes} from './door.mjs'; import {fakeWorkos} from './fake-workos.mjs';
const here=p=>fileURLToPath(new URL(p,import.meta.url)), listen=(s,port=0)=>new Promise((ok,no)=>{s.once('error',no);s.listen(port,'127.0.0.1',()=>ok('http://127.0.0.1:'+s.address().port))});
// Made-up papers, so the folder works with no Box account.
const PAPERS={11:['Train.txt','City Rail\nAirport to centre, 2 tickets\nTotal 18.40 EUR'],12:['Hotel.txt','Hotel Azul\n3 nights\nTotal 412.00 EUR'],13:['Dinner.txt','The Tile House\nDinner for 4\nTotal 96.50 EUR'],14:['Boat.txt','River Boats\n4 tickets\nTotal 60.00 EUR']};
const papers={async list(){return Object.entries(PAPERS).map(([id,[name]])=>({id,name,size:60}))},async read(_,id){const p=Object.hasOwn(PAPERS,id)&&PAPERS[id];return p?{id,name:p[0],data:Buffer.from(p[1])}:null}};
export async function practice({lend,me='Sam',port=0,env={},pagePort=0,seconds=60,workos=fakeWorkos(),ears=null,lent=b=>b.gifts,front=u=>u,dir=fs.mkdtempSync(path.join(os.tmpdir(),'hand-me-down-'))}={}){
  const bakery=JSON.parse(fs.readFileSync(here('./site.json'),'utf8')), book=giftBook(dir,{files:papers,firstSite:site=>site==='page'?BASE:bakery}), procs=new Map(), servers=[], urls=new Map();
  const start=(file,extra)=>new Promise((ok,no)=>{const p=spawn(process.execPath,[here(file)],{env:{PATH:process.env.PATH,...extra}});p.stderr.on('data',d=>console.error(String(d)));p.on('exit',()=>no(new Error(file+' stopped')));p.stdout.on('data',d=>{const m=/PORT (\d+)/.exec(d);if(m)ok({p,url:'http://127.0.0.1:'+m[1]})})});
  book.folders=()=>[{id:'5',name:'Lisbon trip'},{id:'7',name:'Bank and tax'},{id:'8',name:'Photos'},{id:'9',name:'Work'}];
  const fake=fakeFly({sprites:[{name:'giver',labels:['giver'],services:['counter']},{name:'template',labels:['template']}]});
  const fly={...fake,
    async fork(o){const r=await fake.fork(o);const c=createCounter({gifts:lent(book),identify:()=>o.name,codes:workosCodes({fetch:workos.fetch})});servers.push(c);const g=await start('./guest.mjs',{COUNTER:await listen(c),OUTSIDE:'',NEXT:'99:Bank letter.txt',MET:path.join(dir,o.name+'.met'),...env});procs.set(o.name,g.p);urls.set(o.name,await front(g.url));return r},
    async info(n){const i=await fake.info(n);return urls.has(n)?{...i,url:urls.get(n)+'/'}:i},
    // The same question as on Fly, put to the copy's address here.
    asksForCode:(n,...a)=>flyDriver({run:(_,args,o)=>runCommand('sh',['-c',args.at(-1).replace('127.0.0.1:8080',new URL(urls.get(n)).host)],o)}).asksForCode(n,...a),
    async destroy(n){procs.get(n)?.kill();procs.delete(n);return fake.destroy(n)},
  };
  const shop=await start('./shop.mjs',{DIR:dir}), desk=createDesk({fly,book,me,site:'bakery',template:'template',checkpoint:'v1',targetLabel:'giver',practice:shop.url,tip:'No email is sent here. The code is always 246810.',jobs:lend!=='folder'});servers.push(desk);
  // The page that strangers can have for a minute. It is one more gift, with a key of its own.
  const key='practice',c=createCounter({gifts:async n=>({...await book.gifts(n),lends:true}),lend:createLend(),identify:()=>'the-page'});servers.push(c);if(!Object.hasOwn(book.read(),'the-page'))book.add('the-page',{...pageGift(createHash('sha256').update(key).digest('hex'),me),folder:{id:'5',name:'Lisbon trip'}});
  const page=createPage({counter:await listen(c),key,seconds,ears,next:{id:'99',name:'Bank letter.txt'}});servers.push(page.server);const pageUrl=await listen(page.server,pagePort);
  return {page:pageUrl,desk:await listen(desk,port),shop:shop.url,book,close(){shop.p.kill();for(const p of procs.values())p.kill();for(const s of servers){s.closeAllConnections();s.close()}}};
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const p=await practice({me:process.env.ME||'Sam',lend:process.env.LEND,port:Number(process.env.PORT||4180),pagePort:Number(process.env.PAGE_PORT||4181)});console.log('Open '+p.page+' to take the page for a minute, or '+p.desk+' to lend something');
  for(const s of ['SIGINT','SIGTERM'])process.on(s,()=>{p.close();process.exit(0)});
}
