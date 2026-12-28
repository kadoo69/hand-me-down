// Hears what a visitor says out loud, through Fly's Deepgram connector. The key is never on this computer and the sound is never saved.
import {daily,finder} from './connect.mjs';
export function listener({fetch:f=fetch,ms=8000,perDay=150,count='',now=Date.now}={}){
  const find=finder('deepgram',{fetch:f,now}),may=daily(perDay,count,now);
  return {ready:async()=>!!await find(),async hear(sound,type){const base=await find();if(!base||!may())return null;
    try{const r=await f(base+'/v1/listen?model=nova-3&language=multi&smart_format=true&mip_opt_out=true',{method:'POST',headers:{'content-type':type},body:sound,signal:AbortSignal.timeout(ms)});if(!r.ok){console.error('ears '+r.status);find.forget();return null}
      const d=await r.json();return String(d.results?.channels?.[0]?.alternatives?.[0]?.transcript||'').replace(/[.\s]+$/,'').slice(0,200)}catch(e){console.error('ears '+e.name);return null}}};
}
