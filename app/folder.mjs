// One Box folder, read through Fly's connector on the giver's computer. The Box login opens the whole account; this only ever opens the folder that was lent.
import {finder} from './connect.mjs';
const ID=/^\d{1,20}$/, fail=(m,code='UPSTREAM_ERROR')=>Object.assign(new Error(m),{code});
export function boxFiles({base,fetch:f=fetch,ms=10000,most=2_000_000}={}){
  const find=base?async()=>base:finder('box',{fetch:f});
  const get=async p=>{const b=await find();if(!b)throw fail('Box is not connected.','NOT_CONNECTED');return f(b+'/2.0'+p,{redirect:'manual',signal:AbortSignal.timeout(ms)})};
  const json=async r=>{if(!r.ok)throw fail('Box answered '+r.status+'.');return r.json()};
  return {
    // Only the giver's own page asks this, to choose which one to lend. A helper never can.
    async folders(){const d=await json(await get('/folders/0/items?fields=id,type,name&limit=100'));return (d.entries||[]).filter(e=>e.type==='folder'&&ID.test(e.id)).map(e=>({id:e.id,name:String(e.name).slice(0,60)}))},
    async list(folder){if(!ID.test(folder))throw fail('Bad folder');const d=await json(await get('/folders/'+folder+'/items?fields=id,type,name,size&limit=100'));return (d.entries||[]).filter(e=>e.type==='file'&&ID.test(e.id)).map(e=>({id:e.id,name:String(e.name).slice(0,120),size:Number(e.size)||0}))},
    // Asked again on every read, so a file that was moved out of the folder is shut at once. Anything else is null, whether or not it exists.
    async read(folder,id){if(!ID.test(folder)||!ID.test(id))return null;const i=await get('/files/'+id+'?fields=id,name,size,parent');if(i.status===404||i.status===403)return null;const m=await json(i);if(m.parent?.id!==folder)return null;if(m.size>most)throw fail('That file is too big to lend.','TOO_BIG');
      let r=await get('/files/'+id+'/content');if(r.status>=300&&r.status<400){const to=new URL(r.headers.get('location')||'','https://none.invalid');if(to.protocol!=='https:'||!/(^|\.)boxcloud\.com$/.test(to.hostname))throw fail('Box sent the file somewhere unexpected.');r=await f(to.href,{redirect:'error',signal:AbortSignal.timeout(ms)})}
      if(!r.ok)throw fail('Box answered '+r.status+'.');const data=Buffer.from(await r.arrayBuffer());if(data.length>most)throw fail('That file is too big to lend.','TOO_BIG');return {id,name:String(m.name).slice(0,120),data}},
  };
}
