#!/usr/bin/env node
// The giver's page, on the giver's own computer only. Settings: TEMPLATE, CHECKPOINT, GIVER (Sprite name), ME (your name), SITE, OPEN=1 to open each new link to its person, LEND=folder to lend only folders, PREFIX for the names of the copies.
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'; import {randomBytes,createHash} from 'node:crypto'; import {fileURLToPath} from 'node:url';
import {flyDriver} from './fly.mjs'; import {give,takeBack} from './maker.mjs'; import {asset} from './assets.mjs'; import {cleanEmail} from './door.mjs';
const page=fs.readFileSync(new URL('./desk.html',import.meta.url)), menu=JSON.parse(fs.readFileSync(new URL('./jobs.json',import.meta.url),'utf8')).jobs;
const sha=s=>createHash('sha256').update(s).digest('hex');
export function createDesk({fly,book,me,site,template,checkpoint,targetLabel,open=false,practice=null,tip='',prefix='gift-',jobs:mayJobs=true}){
  let busy=Promise.resolve();const one=f=>{const r=busy.then(f,f);busy=r.catch(()=>{});return r};
  let step=0;const mine=async name=>{const g=(await book.list()).filter(g=>g.site===site).find(x=>x.name===name);if(!g)throw new Error('No such gift');return g};
  // The copy's own name decides which of the giver's services it may use at Fly, so the giver chooses how those names begin.
  const idOf=n=>n.slice(n.startsWith(prefix)?prefix.length:5),folders=async()=>book.folders?await book.folders():[];
  const api={
    // Which folders there are to lend. Only this page, on the giver's computer, ever sees the list.
    async folders(){return {folders:await folders()}},
    // How far the gift being made has got, 0 to 4. The knitting on the page follows it.
    async step(){return {step}},
    async list(){return {me,open,practice,...(tip?{tip}:{}),menu:mayJobs?menu:[],gifts:(await book.list()).filter(g=>g.site===site).reverse()}},
    async give({to,email,jobs,folder,yarn,days=0}){
      const t=Date.now();if(typeof to!=='string'||!to.trim())throw new Error('Who is it for?');
      const only=email===undefined||email===''?undefined:cleanEmail(email);
      const slug=to.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'').slice(0,20).replace(/-+$/,'')||'friend', id=slug+'-'+randomBytes(3).toString('hex'), name=prefix+id, key=randomBytes(18).toString('base64url');
      const lent=folder===undefined?null:(await folders()).find(x=>x.id===folder);if(folder!==undefined&&!lent)throw new Error('Choose one folder.');
      const picked=lent||!mayJobs?[]:menu.filter(m=>jobs&&Object.hasOwn(jobs,m.do)).map(m=>({...m,...(m.type==='number'?{maxMove:Math.round(Number(jobs[m.do].percent))/100}:{})}));
      if(!picked.length&&!lent)throw new Error('Choose at least one thing they can do.');
      if(![0,1,7,30].includes(days))throw new Error('Choose how long.');
      step=0;
      // The gift book and the copy are made side by side. The copy has to find itself in the book before the link is handed over.
      const added=Promise.resolve(book.add(name,{to,giver:me,linkHash:sha(key),site,jobs:picked,...(lent?{folder:lent}:{}),...(only?{only}:{}),yarn,until:days?new Date(t+days*864e5).toISOString():null}));added.catch(()=>{});
      let mail;try{const g=await give({fly,template,checkpoint,name,id,targetLabel,open,check:async n=>{const kept=await added;if(only){mail=kept?.mail;if(!mail)throw new Error('The email was not kept, so nothing was made. Update the counter on Fly, then try again.')}await fly.answers(n);if(only)await fly.asksForCode(n,key,Boolean(lent))},onStep:n=>{step=n}});step=4;return {name,link:g.url.replace(/\/$/,'')+(lent?'/folder':'/')+'#k='+key,...(mail?{mail}:{}),seconds:Math.round((Date.now()-t)/100)/10}}
      catch(e){let clear=!e.cleanupErrors?.length;await added.catch(()=>{});try{await book.remove(name)}catch{clear=false}
        if(e.code==='NO_DOOR')throw new Error(e.message+(clear?' The gift was taken back, and there is no link.':' There is no link, but the gift could not be cleared away. If it is in the list, take it back there.'));const cap=/limited to (\d+) sprites/i.exec(e.message);throw cap?new Error('Your Fly plan allows '+cap[1]+' machines and all are in use. Throw away an old copy, then try again.'):e}
    },
    // After too many wrong codes the gift stays shut until the giver says so.
    async reopen({name}){await mine(name);await book.reopen(name);return {}},
    // Two separate locks. Either one alone ends the access, so both are tried even if one fails.
    async back({name}){await mine(name);const t=Date.now();let out=0;const [a,b]=await Promise.allSettled([Promise.resolve(book.back(name)).then(()=>{out=Date.now()-t}),takeBack({fly,id:idOf(name),name})]);
      if(a.status==='rejected'&&b.status==='rejected')throw new Error('It is NOT taken back yet. '+b.reason.message);
      for(const x of [a,b])if(x.status==='rejected')console.error('One lock failed:',x.reason.message);
      // The seconds are when the first lock shut, which is when they were out. The answer waits for both.
      return {seconds:Math.round((out||Date.now()-t)/100)/10,half:a.status==='rejected'||b.status==='rejected'}},
    async remove({name}){const g=await mine(name);if(!g.back){if(!g.until||new Date(g.until)>new Date())throw new Error('Take it back first.');await api.back({name})}try{await fly.destroy(name)}catch(e){if(e.code!=='NOT_FOUND')throw e}await book.remove(name);return {}},
  };
  return http.createServer((q,r)=>{
    const send=(c,o)=>{r.writeHead(c,{'content-type':'application/json','cache-control':'no-store'});r.end(JSON.stringify(o))};
    // Other websites open in the same browser must not be able to use this page.
    if(!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(q.headers.host||''))return send(403,{});
    if(asset(q,r))return;
    if(q.method==='GET'&&q.url==='/'){r.writeHead(200,{'content-type':'text/html; charset=utf-8','cache-control':'no-store','content-security-policy':"default-src 'self' 'unsafe-inline'; img-src data:; frame-ancestors 'none'"});return r.end(page)}
    const k=q.url.slice(5);if(q.method!=='POST'||!q.url.startsWith('/api/')||!Object.hasOwn(api,k))return send(404,{});
    if(q.headers['x-desk']!=='1')return send(403,{});
    let b='';q.on('data',d=>{b+=d;if(b.length>10000)q.destroy()});q.on('end',async()=>{try{const x=JSON.parse(b||'{}')||{};send(200,await(k==='list'||k==='step'||k==='folders'?api[k]():one(()=>api[k](x))))}catch(e){send(200,{why:e.message})}});
  });
}
// The gift book on the giver's Sprite. A gift with an email goes in on standard input, so the address is in no command line.
export const bookOnFly=(fly,giver)=>{const run=(a,input)=>fly.giftBook(giver,a,input);return {list:()=>run(['list']),add:(n,g)=>g.only?run(['add',n,'-'],JSON.stringify(g)):run(['add',n,encodeURIComponent(JSON.stringify(g))]),folders:()=>run(['folders']),reopen:n=>run(['reopen',n]),back:n=>run(['back',n]),remove:n=>run(['remove',n])}};
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const {TEMPLATE,CHECKPOINT,GIVER,TARGET_LABEL=GIVER,ME='Sam',SITE='bakery',OPEN,LEND,PREFIX='gift-',PORT=4190}=process.env;
  if(!TEMPLATE||!CHECKPOINT||!GIVER){console.error('Set TEMPLATE, CHECKPOINT and GIVER.');process.exit(1)}
  const fly=flyDriver(), book=bookOnFly(fly,GIVER);
  const s=createDesk({fly,book,me:ME,site:SITE,template:TEMPLATE,checkpoint:CHECKPOINT,targetLabel:TARGET_LABEL,open:OPEN==='1',prefix:PREFIX,jobs:LEND!=='folder'}).listen(Number(PORT),'127.0.0.1',()=>console.log('http://127.0.0.1:'+s.address().port));
}
