// Sam's own Box keeps the list of who has which folder. The giver's counter writes it, the helper has no part in it, and it lies beside the lent folders, never in one.
// This one file is all that is ever written to Box. Box keeps the older versions of it, so it is also the history.
import fs from 'node:fs'; import path from 'node:path';
export const FILE='Who has my folders.md', HEAD='# Who has my folders';
const day=t=>new Date(t).toLocaleDateString('en-GB',{day:'numeric',month:'short',year:'numeric',timeZone:'UTC'}), at=t=>day(t)+', '+new Date(t).toISOString().slice(11,16)+' UTC', tidy=s=>String(s).replace(/[\\`*_\[\]<>#|\r\n]/g,' ').trim();
const many=(n,one)=>n+' '+one+(n===1?'':'s');
export function ledger(folders){
  return [HEAD,'','Hand-me-down keeps this list. Everything else in this Box stays shut.','',...folders.flatMap(({name,gifts})=>['## '+tidy(name),'',...(gifts.some(g=>!g.ended)?[]:['- Not lent to anybody now','']),...gifts.flatMap(({to,until,reads,ended})=>{const ok=reads.filter(r=>r.ok),no=reads.filter(r=>!r.ok),names=[...new Set(ok.map(r=>tidy(r.file)))].sort();
    return [ended?'- No longer lent to **'+tidy(to)+'**':'- Lent to **'+tidy(to)+'**, to read only, until '+(until?day(until):'it is taken back'),ok.length?'- Last opened '+at(ok.at(-1).at)+': '+names.slice(0,12).join(', ')+(names.length>12?' and '+(names.length-12)+' more':''):ended?'- Never opened':'- Not opened yet',...(no.length?['- Tried to open something else '+many(no.length,'time')+'. Refused every time. Last try '+at(no.at(-1).at)]:[]),'']})])].join('\n');
}
export function boxList({dir,book,files,now=Date.now,every=120000}){
  const f=path.join(dir,'box-list.json');let kept={id:'',folders:{},text:''},seen=null,due=0,busy=false;try{kept={...kept,...JSON.parse(fs.readFileSync(f,'utf8'))}}catch{}
  const reads=n=>{try{return JSON.parse(fs.readFileSync(path.join(dir,'state',n+'.json'),'utf8')).reads||[]}catch{return []}};
  // A change in what is lent is written at once. Openings are written every two minutes at most.
  return async()=>{if(busy)return;let m;try{m=fs.statSync(path.join(dir,'gifts.json')).mtimeMs}catch{return}if(m===seen&&now()<due)return;busy=true;seen=m;due=now()+every;
    try{const lent=new Map(),over=g=>Boolean(g.back||g.until&&Date.parse(g.until)<=now());for(const [n,g] of Object.entries(book.read()))if(g.folder){kept.folders[g.folder.id]=g.folder.name;lent.set(g.folder.id,[...lent.get(g.folder.id)||[],{to:g.to,until:g.until,ended:over(g),reads:reads(n)}])}for(const [id,l] of lent)lent.set(id,[...l.filter(g=>!g.ended),...l.filter(g=>g.ended).slice(-5)]);
      const all=Object.entries(kept.folders).map(([id,name])=>({name,gifts:lent.get(id)||[]}));if(!all.length)return;const text=ledger(all);if(text===kept.text)return;
      kept.id=await files.keep(kept.id,FILE,text,HEAD);kept.text=text;fs.writeFileSync(f,JSON.stringify(kept),{mode:0o600});
    }catch(e){due=now()+60000;console.error('box list: '+(e.message||e.name))}finally{busy=false}};
}
