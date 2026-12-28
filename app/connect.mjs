// Two small things every outside service needs: its address at Fly's gateway, and a daily limit that survives restarts.
import fs from 'node:fs';
// A connector the giver made himself is listed under "custom_api". "host" says which service it must lead to; the giver's name for it settles a tie, and decides alone when Fly names no host.
export function finder(provider,{fetch:f=fetch,now=Date.now,host=''}={}){
  const kind=host?'custom_api':provider, named=c=>[c.display_name,c.provider_account_name].some(n=>typeof n==='string'&&n.trim().toLowerCase()===provider), leads=c=>c.upstream_host.toLowerCase()===host;
  const pick=list=>{const all=(Array.isArray(list)?list:[]).filter(c=>c?.provider===kind&&typeof c.gateway_base_url==='string');if(!host)return all[0];const fit=all.filter(c=>typeof c.upstream_host==='string'&&c.upstream_host?leads(c):named(c));return fit.find(named)||fit[0]};
  let base='',next=0,looking=null;
  const look=async()=>{next=now()+20000;for(let i=0;i<2&&!base;i++)try{const r=await f('http://sprite.internal/v1/gateway/list?provider='+kind,{signal:AbortSignal.timeout(3000)}),d=await r.json();base=(pick(d.connections)?.gateway_base_url||'').replace(/\/+$/,'');break}catch{next=now()+1000}return base};
  // Everybody who asks while a look is under way waits for that one.
  const find=async()=>base||looking||(now()<next?base:looking=look().finally(()=>{looking=null}));
  return Object.assign(find,{forget(ms=20000){base='';next=now()+ms}});
}
export function daily(perDay,count='',now=Date.now){
  let used={day:'',n:0};try{if(count)used=JSON.parse(fs.readFileSync(count,'utf8'))}catch{}
  return ()=>{const day=new Date(now()).toISOString().slice(0,10);if(used.day!==day)used={day,n:0};if(used.n>=perDay)return false;used.n++;if(count)try{fs.writeFileSync(count,JSON.stringify(used))}catch{return false}return true};
}
