// The whole product through its pages: the giver's desk, two real guest processes' links, and the website itself.
import test from 'node:test'; import assert from 'node:assert/strict'; import http from 'node:http'; import {gunzipSync} from 'node:zlib'; import {practice} from './practice.mjs';
const post=async(base,p,body,h={})=>{const r=await fetch(base+'/api/'+p,{method:'POST',headers:{'content-type':'application/json',...h},body:JSON.stringify(body||{})});return r.json()};
const jobs=pct=>({notice:{},price:{percent:pct}});
const open=async(t,opt={})=>{const P=await practice({me:'Sam'});t.after(()=>P.close());const d=(p,b)=>post(P.desk,p,b,{'x-desk':'1'}),g=await d('give',{to:'Rosa',jobs:jobs(30),yarn:'pine',days:0,...opt});assert.equal(g.why,undefined);const u=new URL(g.link),as=key=>(p,b)=>post(u.origin,p,b,{'x-gift-key':key});return {P,d,name:g.name,as,rosa:as(u.hash.slice(3)),origin:u.origin}};

test('a gift passed on once: less power, one shared site, and each can take back what they lent',async t=>{
  const {P,d,name,rosa,as}=await open(t);const me=await rosa('start');
  assert.deepEqual([me.to,me.from,me.yarn,me.name,me.chain],['Rosa','Sam','pine',name,['Sam','Rosa']]);
  assert.equal((await rosa('pass',{to:'Bo',jobs:[{do:'price',maxMove:.5}]})).ok,undefined,'never more than she has');
  const p=await rosa('pass',{to:'Bo',jobs:[{do:'price',maxMove:.1}]});assert.equal(p.ok,true);const bo=as(p.key),b=await bo('start');
  assert.deepEqual([b.to,b.from,b.chain,b.jobs.map(j=>[j.do,j.maxMove])],['Bo','Rosa',['Sam','Rosa','Bo'],[['price',.1]]]);
  const far=await bo('ask',{text:'croissants are 4.20'});assert.equal(far.ok,undefined,'20% is over his 10%');assert.match(far.say||far.why,/3\.85|10%/);
  const a=await bo('ask',{text:'croissants are 3.80'});assert.equal(a.ok,true);assert.equal((await bo('do',a)).ok,true);
  assert.match(await (await fetch(P.shop)).text(),/3\.80/);
  const card=(await d('list')).gifts[0];assert.equal(card.log.at(-1).by,'Bo');assert.equal(card.links[0].to,'Bo');
  for(const s of [me,b,card])assert.doesNotMatch(JSON.stringify(s),/[0-9a-f]{64}/,'no link hash reaches a page');
  assert.equal((await rosa('unpass',{id:p.id})).ok,true);const over=await bo('start');assert.deepEqual([over.gone,over.from],[true,'Rosa']);assert.equal((await rosa('start')).to,'Rosa');
  await d('back',{name});assert.equal((await rosa('start')).gone,true);assert.match(await (await fetch(P.shop)).text(),/3\.80/,'the work stays');
});
test('the desk: how long, which yarn, and a gift cannot be thrown away while it is lent',async t=>{
  const {d,name,rosa}=await open(t,{days:7,yarn:'nonsense'});const me=await rosa('start'),days=(new Date(me.until)-Date.now())/864e5;
  assert.ok(days>6.9&&days<=7);assert.equal(me.yarn,'cranberry');assert.match((await d('remove',{name})).why,/Take it back first/);
  assert.match((await d('give',{to:'Al',jobs:jobs(30),days:3})).why,/how long/);
});
test('every break-in is refused, also for somebody it was passed on to',async t=>{
  const {rosa,as}=await open(t);const p=await rosa('pass',{to:'Bo',jobs:[{do:'price',maxMove:.1}]});
  for(const who of [rosa,as(p.key)]){const a=await who('attack');assert.ok(a.length>=7);for(const x of a)assert.equal(x.result,'Refused',x.name)}
  assert.equal((await as('wrong')('start')).locked,true);
});
test('pages can load every file they name, small when the browser allows it',async t=>{
  const {P,origin}=await open(t);
  for(const base of [P.desk,origin]){const html=await (await fetch(base+'/')).text(),need=[...html.matchAll(/(?:src|href)=["']?(\/[\w./-]+)|from '(\/[\w.]+)'/g)].map(m=>m[1]||m[2]);assert.ok(need.length>=4);
    for(const f of need)assert.equal((await fetch(base+f)).status,200,f)}
  const raw=await new Promise(ok=>http.get(origin+'/look.css',{headers:{'accept-encoding':'gzip'}},r=>{const c=[];r.on('data',x=>c.push(x));r.on('end',()=>ok({h:r.headers,b:Buffer.concat(c)}))}));
  assert.equal(raw.h['content-encoding'],'gzip');assert.match(gunzipSync(raw.b).toString(),/@font-face/);
});
test('two gifts for one shop share one daily price limit, even after the first is gone',async t=>{
  const {P,d,name,rosa}=await open(t);const a=await rosa('ask',{text:'croissants are 4.50'});assert.equal((await rosa('do',a)).ok,true);
  const g=await d('give',{to:'Al',jobs:jobs(30),yarn:'coal',days:0}),u=new URL(g.link),al=(p,b)=>post(u.origin,p,b,{'x-gift-key':u.hash.slice(3)});
  assert.equal((await al('ask',{text:'croissants are 5.50'})).ok,undefined,'30% of the morning price, not of what Rosa made it');
  await d('back',{name});assert.equal((await al('ask',{text:'croissants are 5.50'})).ok,undefined);
  const ok=await al('ask',{text:'croissants are 4.55'});assert.equal(ok.ok,true);assert.equal((await al('do',ok)).ok,true);assert.match(await (await fetch(P.shop)).text(),/4\.55/);
});
test('the desk says how far the gift has got, and nothing is left behind if the book refuses it',async t=>{
  const {d}=await open(t);assert.equal((await d('step')).step,4);
  assert.match((await d('give',{to:'<b>',jobs:jobs(30)})).why,/Bad to/);assert.equal((await d('list')).gifts.length,1);
});
