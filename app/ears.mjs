// Hears what a visitor says and answers out loud, through Fly's Deepgram connector. The key is never on this computer and the sound is never saved.
// It only reads out sentences that this computer wrote itself, each of them once, so nobody can use it to say something else.
import {randomBytes} from 'node:crypto'; import {daily,finder} from './connect.mjs';
const VOICES={en:'thalia',es:'celeste',de:'viktoria',fr:'agathe',nl:'rhea',it:'livia',ja:'izanami'};
export function listener({fetch:f=fetch,ms=8000,perDay=300,count='',now=Date.now}={}){
  const find=finder('deepgram',{fetch:f,now}),may=daily(perDay,count,now),mayTalk=daily(perDay,count&&count+'-aloud',now),kept=new Map();
  const call=async(path,type,body)=>{const base=await find();if(!base)return null;const r=await f(base+path+'&mip_opt_out=true',{method:'POST',headers:{'content-type':type},body,signal:AbortSignal.timeout(ms)});if(r.ok)return r;console.error('ears '+r.status);find.forget();return null};
  const speak=async(text,l)=>{try{if(!await find()||!mayTalk())return null;const r=await call('/v1/speak?model=aura-2-'+VOICES[l]+'-'+l+'&encoding=mp3','application/json',JSON.stringify({text}));return r&&Buffer.from(await r.arrayBuffer())}catch(e){console.error('ears '+e.name);return null}};
  return {ready:async()=>!!await find(),
    async hear(sound,type){try{if(!await find()||!may())return null;const r=await call('/v1/listen?model=nova-3&language=multi&smart_format=true',type,sound);if(!r)return null;
      const a=(await r.json()).results?.channels?.[0]?.alternatives?.[0];return {heard:String(a?.transcript||'').replace(/[.\s]+$/,'').slice(0,200),lang:/^[a-z]{2}/.exec(a?.languages?.[0]||'')?.[0]||'en'}}catch(e){console.error('ears '+e.name);return null}},
    // "own" marks words the model chose, which are in the visitor's language. Everything else this helper says is English.
    // An answer is said short, because a longer sentence takes seconds longer to make. A refusal is said with its reason.
    keep(x,lang){const first=x?.did||x?.say,own=x?.own&&lang!=='en',l=own?lang:'en';if(typeof lang!=='string'||!first||!Object.hasOwn(VOICES,l))return {};
      const text=(own||x.did||x.total?first:first+' '+(x.more||'')).replace(/ as [0-9a-f]{7,40}\b/,'').trim().slice(0,400),id=randomBytes(16).toString('base64url');if(kept.size>=50)kept.delete(kept.keys().next().value);kept.set(id,{sound:speak(text,l),till:now()+60000});return {aloud:id}}, // made at once, so it is ready when the page asks
    async say(id){const k=kept.get(id);kept.delete(id);return !k||k.till<now()?null:k.sound}};
}
// The sound itself, for a page that asks for it.
export const aloud=(ears,q,r)=>{const id=q.method==='GET'&&ears&&/^\/api\/aloud\/([\w-]{22})$/.exec(q.url)?.[1];if(!id)return false;ears.say(id).then(b=>{r.writeHead(b?200:404,{'content-type':b?'audio/mpeg':'application/json','cache-control':'no-store','x-content-type-options':'nosniff'});r.end(b||'{}')});return true};
