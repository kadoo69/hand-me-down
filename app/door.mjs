// The door of a gift that only one person can open. It stands on the giver's side, in front of every read and every job.
// WorkOS makes the six digit code and emails it. The answer also carries the code, so the counter keeps a fingerprint of it for ten minutes and compares by itself.
// It never calls WorkOS's own "authenticate": that wants the key in the body, and the key stays with Fly.
import {createHash,randomBytes,scrypt,timingSafeEqual} from 'node:crypto'; import {promisify} from 'node:util'; import {finder} from './connect.mjs';
const slow=promisify(scrypt), MIN=60e3, LASTS=10*MIN, HOUR=60*MIN, WRONG=5, TOTAL=20, CODES=5, FAILS=10, GAP=30e3, STAY=30*24*HOUR, sha=s=>createHash('sha256').update(s).digest('hex');
const same=(a,b)=>{const x=Buffer.from(String(a),'hex'),y=Buffer.from(String(b),'hex');return x.length>0&&x.length===y.length&&timingSafeEqual(x,y)};
export function cleanEmail(e){const s=typeof e==='string'?e.trim():'';if(s.length>254||!/^[^\s@<>"'(),:;\\[\]\x00-\x1f\x7f]{1,64}@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$/i.test(s))throw new Error('That email does not look right.');return s}
// Enough for its owner to know which inbox to open, and too little for anybody else.
export const mask=e=>{const [a,d]=String(e).split('@'),end=String(d||'').split('.').pop();return [...a][0]+'•••@'+(d||'')[0]+'•••.'+end};
// send(email) gives {code,until} or throws. The key is added by Fly's connector on the way out.
export function workosCodes({fetch:f=fetch,now=Date.now,ms=8000}={}){
  const find=finder('workos',{fetch:f,now,host:'api.workos.com'}), fail=(m,code)=>Object.assign(new Error(m),{code});
  return {async ready(){return Boolean(await find())},
    async send(email){const base=await find();if(!base)throw fail('WorkOS is not connected','NOT_CONNECTED');
      const r=await f(base+'/user_management/magic_auth',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email}),signal:AbortSignal.timeout(ms)});
      if(!r.ok){if(r.status===403||r.status===404)find.forget(1000);throw fail('WorkOS answered '+r.status,'NOT_SENT')}
      const d=await r.json().catch(()=>null), until=Date.parse(d?.expires_at);
      if(!/^\d{6}$/.test(d?.code)||typeof d.email!=='string'||d.email.toLowerCase()!==email.toLowerCase()||!Number.isFinite(until))throw fail('WorkOS gave an answer that cannot be used');
      return {code:d.code,until}}};
}
const DOWN='The code could not be sent just now, so this stays shut.';
// After twenty wrong codes in all with no right one between, only the giver can open the gift again.
export const isClosed=s=>s?.misses>=TOTAL;
export const reopened=s=>isClosed(s)?{...s,misses:0,code:null}:s;
export function createDoor({codes=null,now=Date.now}={}){
  const lines=new Map(), memory=new Map(), time=()=>new Date(now()).getTime();
  // One thing at a time for each gift, so two guesses can never count as one.
  const queue=(name,fn)=>{const p=(lines.get(name)||Promise.resolve()).then(fn).catch(e=>{if(e.code==='GONE')return {ok:false,gone:true};throw e}),q=p.catch(()=>{});lines.set(name,q);q.then(()=>{if(lines.get(name)===q)lines.delete(name)});return p};
  const store=(name,g)=>{if(g.doorStore)return g.doorStore;if(!memory.has(name)){let s=null;memory.set(name,{async readState(){return structuredClone(s)},async writeState(n){s=structuredClone(n)}})}return memory.get(name)};
  const read=async(name,g)=>{const s=await store(name,g).readState();return {asks:Array.isArray(s?.asks)?s.asks:[],fails:Array.isArray(s?.fails)?s.fails:[],misses:Number.isInteger(s?.misses)?s.misses:0,code:s?.code||null,sessions:Array.isArray(s?.sessions)?s.sessions:[]}};
  const usable=(c,t)=>Boolean(c)&&c.until>t&&c.wrong<WRONG;
  const no=(state,why)=>({ok:false,state,why}), closed=g=>no('closed','There were too many wrong codes. '+g.giver+' can open it again.');
  return {
    // What a page may know while the door is shut. The address itself never leaves.
    async shut(name,g){let sent=false;try{sent=usable((await read(name,g)).code,time())}catch{}return {ok:false,door:true,giver:g.giver,to:g.to,mail:mask(g.only),...(sent?{sent}:{})}},
    async live(name,g,link,session){if(typeof session!=='string'||!/^[\w-]{43}$/.test(session))return false;const h=sha(session),t=time();let ok=false;for(const s of (await read(name,g)).sessions)if(same(s.hash,h)&&s.link===link&&s.until>t)ok=true;return ok},
    ask(name,g){return queue(name,async()=>{
      const t=time(), box=store(name,g), s=await read(name,g);if(isClosed(s))return closed(g);s.asks=s.asks.filter(a=>a>t-HOUR);s.fails=s.fails.filter(a=>a>t-LASTS);
      if(s.asks.length&&t-s.asks.at(-1)<GAP&&usable(s.code,t))return no('wait','A code is on its way. Give it half a minute.');
      if(s.asks.length>=CODES)return no('many','Five codes were asked for in one hour. Try again in '+Math.max(1,Math.ceil((s.asks[0]+HOUR-t)/MIN))+' minutes.');
      if(s.fails.length>=FAILS)return no('down',DOWN);
      // Counted before it is sent, and the old code ends here, so nothing that goes wrong later can leave an extra one behind.
      s.asks.push(t);s.code=null;await box.writeState(s);
      try{if(!codes)throw Object.assign(new Error('WorkOS is not connected'),{code:'NOT_CONNECTED'});
        const {code,until}=await codes.send(g.only), salt=randomBytes(16).toString('hex');
        s.code={hash:(await slow(code,salt,32)).toString('hex'),salt,until:Math.min(until,t+LASTS),wrong:0};if(s.code.until<=time())throw new Error('The code had already ended');
        await box.writeState(s);return {ok:true,ms:s.code.until-time()}
      }catch(e){if(e.code==='GONE')throw e;console.error('door '+(e.name==='TimeoutError'?'WorkOS did not answer in time':/^WorkOS|^The code/.test(e.message)?e.message:'could not send a code'));
        // WorkOS said no, so it was not a code. When there was no clear answer, it stays counted.
        if(e.code==='NOT_CONNECTED'||e.code==='NOT_SENT'){s.asks.pop();if(e.code==='NOT_SENT')s.fails.push(t);await box.writeState(s)}return no('down',DOWN)}
    })},
    open(name,g,link,typed){return queue(name,async()=>{
      const code=typeof typed==='string'?typed.replace(/\s/g,''):'', t=time(), box=store(name,g);if(!/^\d{6}$/.test(code))return no('six','The code has six digits.');
      const s=await read(name,g);if(isClosed(s))return closed(g);if(!s.code||s.code.until<=t)return no('ended','Codes work once and last 10 minutes.');if(s.code.wrong>=WRONG)return no('spent','That was five wrong codes.');
      // The guess is counted before it is checked.
      s.code.wrong++;s.misses++;const tried=s.code;if(isClosed(s))s.code=null;await box.writeState(s);
      if(!same((await slow(code,tried.salt,32)).toString('hex'),tried.hash)){if(isClosed(s))return closed(g);const left=WRONG-tried.wrong;return left?no('wrong',left===1?'You have one more try.':'You have '+left+' more tries.'):no('spent','That was five wrong codes.')}
      const session=randomBytes(32).toString('base64url'), end=g.until?Date.parse(g.until):Infinity;s.code=null;s.misses=0;
      s.sessions=[...s.sessions.filter(x=>x.until>t),{hash:sha(session),link,until:Math.min(end,t+STAY)}].slice(-10);await box.writeState(s);return {ok:true,session}
    })},
  };
}
