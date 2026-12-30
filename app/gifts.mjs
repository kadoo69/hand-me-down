// The giver's list of gifts, kept on the giver's own Sprite. Also a small command: node gifts.mjs add|folder|folders|reopen|back|remove|list ("add <name> -" reads the gift from standard input)
import fs from 'node:fs'; import path from 'node:path'; import {fileURLToPath} from 'node:url'; import {fileStore,fileState,githubStore} from './store.mjs'; import {boxFiles} from './folder.mjs'; import {cleanEmail,mask,workosCodes,isClosed,reopened} from './door.mjs';
const NAME=/^[a-z0-9][a-z0-9-]{0,62}$/, TYPES=new Set(['text','number','hours','choice']);
const ISO_DATE=/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;
const MAX_UNTIL_MS=400*86400e3;
const SLEEP_BUF=new Int32Array(new SharedArrayBuffer(4));
const okName=n=>{if(typeof n!=='string'||!NAME.test(n))throw new Error('Bad name');return n};
const isPassed=(u,nowMs)=>u!=null&&(typeof u!=='string'||Number.isNaN(Date.parse(u))||Date.parse(u)<=nowMs);
function checkFolder(f){if(typeof f?.id!=='string'||!/^[1-9]\d{0,19}$/.test(f.id)||typeof f.name!=='string'||!f.name.trim()||f.name.length>60||/[<>\x00-\x1f]/.test(f.name))throw new Error('Choose one folder');return {id:f.id,name:f.name.trim()}}
export function checkGift(g,now=new Date()){
  if(!g||typeof g!=='object')throw new Error('Bad gift');
  for(const k of ['to','giver'])if(typeof g[k]!=='string'||!g[k].trim()||g[k].length>40||/[<>\x00-\x1f]/.test(g[k]))throw new Error('Bad '+k);
  if(!/^[0-9a-f]{64}$/.test(g.linkHash||''))throw new Error('Bad link hash');
  okName(g.site);
  // A lent folder is enough on its own. Without one, a gift needs a job.
  const folder=g.folder===undefined?null:checkFolder(g.folder);
  if(!Array.isArray(g.jobs)||!g.jobs.length&&!folder||g.jobs.length>12)throw new Error('Choose at least one job');
  const jobs=g.jobs.map(j=>{
    if(!TYPES.has(j.type)||!Number.isInteger(j.perDay)||j.perDay<1||j.perDay>(j.type==='choice'||j.type==='text'?5000:100))throw new Error('Bad job');
    for(const k of ['do','field'])if(!/^[a-z]{1,20}$/.test(j[k]||''))throw new Error('Bad job');
    if(j.type==='number'&&!(j.maxMove>0&&j.maxMove<=1))throw new Error('A price job needs a limit');
    if(j.type==='choice'&&!(Array.isArray(j.options)&&j.options.length&&j.options.length<=20&&j.options.every(o=>/^[a-z]{1,20}$/.test(o))))throw new Error('A choice needs its options');
    return {do:j.do,label:String(j.label||j.do).slice(0,60),field:j.field,type:j.type,perDay:j.perDay,...(j.type==='text'?{max:Math.min(200,j.max||80)}:{}),...(j.type==='number'?{maxMove:j.maxMove}:{}),...(j.type==='choice'?{options:[...j.options]}:{})};
  });
  // Whose email opens it. Left out, the link alone is enough.
  const only=g.only===undefined?null:cleanEmail(g.only);
  let until=null;
  if(g.until!==undefined&&g.until!==null){
    if(typeof g.until!=='string'||!ISO_DATE.test(g.until))throw new Error('Bad until');
    const t=Date.parse(g.until), nowMs=new Date(now).getTime();
    if(Number.isNaN(t)||Number.isNaN(nowMs)||t<=nowMs||t-nowMs>MAX_UNTIL_MS)throw new Error('Bad until');
    until=g.until;
  }
  return {to:g.to.trim(),giver:g.giver.trim(),linkHash:g.linkHash,site:g.site,jobs,back:false,until,...(folder?{folder}:{}),...(only?{only}:{}),yarn:['cranberry','pine','coal'].includes(g.yarn)?g.yarn:'cranberry'};
}
export function giftBook(dir,{github,files,firstSite,listed=false,now=()=>new Date()}={}){
  const f=path.join(dir,'gifts.json'), lockDir=f+'.lock', stores=new Map(), states=new Map(), once=(m,k,make)=>{if(!m.has(k))m.set(k,make());return m.get(k)};
  const read=()=>{try{return JSON.parse(fs.readFileSync(f,'utf8'))}catch(e){if(e.code==='ENOENT')return {};throw e}};
  const save=b=>{fs.mkdirSync(dir,{recursive:true});const t=f+'.'+process.pid+'.tmp';fs.writeFileSync(t,JSON.stringify(b,null,2),{mode:0o600});fs.renameSync(t,f)};
  const withLock=fn=>{
    fs.mkdirSync(dir,{recursive:true});
    const deadline=Date.now()+3000;
    for(;;){
      try{fs.mkdirSync(lockDir);break}catch(e){
        if(e.code!=='EEXIST')throw e;
        try{if(Date.now()-fs.statSync(lockDir).mtimeMs>10000){fs.rmSync(lockDir,{recursive:true,force:true});continue}}catch(se){if(se.code==='ENOENT')continue}
        if(Date.now()>=deadline)throw new Error('Could not lock gifts.json');
        Atomics.wait(SLEEP_BUF,0,0,20);
      }
    }
    try{return fn()}finally{fs.rmSync(lockDir,{recursive:true,force:true})}
  };
  const store=site=>once(stores,site,()=>github?githubStore({...github,path:site+'.json'}):fileStore(path.join(dir,'sites',site),typeof firstSite==='function'?firstSite(site):firstSite));
  const state=n=>once(states,n,()=>fileState(path.join(dir,'state',n+'.json')));
  const doorFile=n=>path.join(dir,'state',n+'.door.json'), doorNow=n=>{try{return JSON.parse(fs.readFileSync(doorFile(n),'utf8'))}catch(e){if(e.code==='ENOENT')return null;throw e}};
  const putDoor=(n,s)=>{const f=doorFile(n),t=f+'.'+process.pid+'.tmp';fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(t,JSON.stringify(s),{mode:0o600,flush:true});fs.renameSync(t,f)};
  // Written only while the same gift is still lent, under the lock that taking back uses, so nothing comes back after it.
  const door=(n,g)=>({async readState(){return doorNow(n)},async writeState(s){withLock(()=>{const b=read(),is=Object.hasOwn(b,n)&&b[n];if(!is||is.back||is.linkHash!==g.linkHash||isPassed(is.until,new Date(now()).getTime()))throw Object.assign(new Error('That gift has ended'),{code:'GONE'});putDoor(n,s)})}});
  const addLink=(name,rec)=>withLock(()=>{
    okName(name);
    const b=read();
    if(!Object.hasOwn(b,name))throw new Error('No such gift');
    if(!Array.isArray(b[name].links))b[name].links=[];
    // Links that ended over an hour ago are forgotten, unless somebody still holds one that came from them.
    const old=new Date(now()).getTime()-3600e3,kept=b[name].links;b[name].links=kept.filter(l=>!(l?.until&&Date.parse(l.until)<old)||kept.some(c=>c?.parent===l.hash));
    b[name].links.push(rec);
    save(b);
  });
  const dropLink=(name,hash)=>withLock(()=>{
    okName(name);
    const b=read();
    if(!Object.hasOwn(b,name)||!Array.isArray(b[name].links))return;
    const link=b[name].links.find(l=>l&&l.hash===hash);
    if(!link)return;
    link.back=true;
    save(b);
  });
  return {
    store, read,
    async gifts(name){
      if(typeof name!=='string'||!NAME.test(name))return null;
      const b=read();
      if(!Object.hasOwn(b,name))return null;
      const g=b[name], back=Boolean(g.back)||isPassed(g.until,new Date(now()).getTime());
      return {...g,back,store:store(g.site),...(files?{files}:{}),...(listed?{listed}:{}),stateStore:state(name),...(Object.hasOwn(g,'only')?{doorStore:door(name,g)}:{}),starts:once(states,'site:'+g.site,()=>fileState(path.join(dir,'sites',g.site,'starts.json'))),addLink:rec=>addLink(name,rec),dropLink:hash=>dropLink(name,hash)};
    },
    add(name,g){okName(name);return withLock(()=>{const b=read();if(Object.hasOwn(b,name))throw new Error('That gift exists already');const d=new Date(now());b[name]={...checkGift(g,d),madeAt:d.toISOString()};save(b);return b[name].only?{mail:mask(b[name].only)}:{}})},
    // Lends one folder with a gift that exists already, or with null stops lending it.
    folder(name,folder){okName(name);withLock(()=>{const b=read();if(!Object.hasOwn(b,name))throw new Error('No such gift');if(folder)b[name].folder=checkFolder(folder);else delete b[name].folder;save(b)})},
    back(name){okName(name);withLock(()=>{const b=read();if(!Object.hasOwn(b,name))return;b[name].back=true;save(b);fs.rmSync(doorFile(name),{force:true})})},
    remove(name){okName(name);withLock(()=>{const b=read();delete b[name];save(b);fs.rmSync(path.join(dir,'state',name+'.json'),{force:true});fs.rmSync(doorFile(name),{force:true});states.delete(name)})},
    // Lets the person try codes again after too many wrong ones.
    reopen(name){okName(name);withLock(()=>{const b=read();if(!Object.hasOwn(b,name)||b[name].back)throw new Error('No such gift');const s=doorNow(name);if(isClosed(s))putDoor(name,reopened(s))})},
    async list(){
      const out=[];
      for(const [name,g] of Object.entries(read())){
        const only=g.only;let closed=false;if(only&&!g.back)try{closed=isClosed(doorNow(name))}catch{}
        let log=[];try{log=(await state(name).readState())?.log||[]}catch{}
        const {linkHash,links:rawLinks,only:_,...safe}=g;
        const arr=Array.isArray(rawLinks)?rawLinks:[], names=new Map();
        if(typeof linkHash==='string')names.set(linkHash,g.to);
        for(const l of arr)if(l&&typeof l==='object'&&typeof l.hash==='string'&&!names.has(l.hash))names.set(l.hash,l.to);
        const links=arr.filter(l=>l&&typeof l==='object').map(l=>({
          id:typeof l.hash==='string'?l.hash.slice(0,12):'',
          to:l.to,
          from:typeof l.parent==='string'&&names.has(l.parent)?names.get(l.parent):null,
          jobs:Array.isArray(l.jobs)?l.jobs.map(j=>typeof j==='string'?j:j?.do).filter(Boolean):[],
          until:l.until??null,
          back:Boolean(l.back),
        }));
        const safeLog=log.slice(-5).map(e=>{if(!e||typeof e!=='object')return e;const {link,...rest}=e;return rest});
        out.push({name,...safe,...(only?{mail:mask(only)}:{}),...(closed?{closed}:{}),links,log:safeLog});
      }
      return out;
    },
  };
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const [cmd,name,data]=process.argv.slice(2), book=giftBook(process.env.DIR||path.join(process.env.HOME,'data'));
  try{
    let more={};if(cmd==='add'){let g;try{g=JSON.parse(data==='-'?fs.readFileSync(0,'utf8'):decodeURIComponent(data))}catch{throw new Error('The gift could not be read.')}if(g?.only!==undefined&&!await workosCodes().ready())throw new Error('Codes by email are not connected yet. Leave the email out, or connect WorkOS at Fly.');more=book.add(name,g)}else if(cmd==='folder')book.folder(name,data&&JSON.parse(decodeURIComponent(data)));else if(cmd==='reopen')book.reopen(name);else if(cmd==='back')book.back(name);else if(cmd==='remove')book.remove(name);else if(cmd!=='list'&&cmd!=='folders')throw new Error('add, folder, folders, reopen, back, remove or list');
    console.log(JSON.stringify(cmd==='list'?await book.list():cmd==='folders'?await boxFiles().folders():{ok:true,...more}));
  }catch(e){console.error(e.message);process.exitCode=1}
}
