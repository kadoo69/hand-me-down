// Anybody who visits can be the one who lends. The folders are made up, but the rules are kept here, on the giver's Sprite, like the real ones.
// The helper's page may only ask. It has one key for the friend and one for the lender, and only their hashes reach this file.
import fs from 'node:fs';
const HASH=/^[0-9a-f]{64}$/, NAME=/^\p{L}[\p{L} .'’-]{0,19}$/u, NEXT={id:'900',name:'Bank letter.txt'};
const FOLDERS=[
  {id:'1',name:'Flat repairs',ideas:['What did it all cost?','Split it three ways','What cost the most?'],papers:{101:['Plumber.txt','Clearwater Plumbing\nKitchen tap replaced\nTotal 180.00 EUR'],102:['Paint.txt','Corner Hardware\nWhite paint, 3 tins\nTotal 64.50 EUR'],103:['Door lock.txt','Keystone Locks\nNew lock for the front door\nTotal 95.00 EUR'],104:['Boiler.txt','Northside Heating\nYearly boiler check\nTotal 120.00 EUR']}},
  {id:'2',name:'Looking after Miso',ideas:['What does Miso eat?','Which days are pill days?','Who do I call if she is ill?'],papers:{201:['Food.txt','Miso the cat\nBreakfast at 7:30: half a tin of fish\nDinner at 18:00: half a tin of fish and a handful of dry food\nNever milk'],202:['Pills.txt','Miso the cat\nOne white pill every Monday and Thursday, with dinner'],203:['Vet.txt','Harbour Vets\nOpen every day, 8:00 to 20:00\nPhone 555 0142\nSay it is for Miso'],204:['Keys.txt','The spare key is with the neighbour at number 4']}},
  {id:'3',name:'Wedding quotes',ideas:['What would it all cost?','Who needs a deposit?','What costs the most?'],papers:{301:['Hall.txt','The Old Mill\nHall for 80 people, one day\nDeposit 300.00 EUR by 1 March\nTotal 2400.00 EUR'],302:['Band.txt','The Night Owls\nFour hours of music\nDeposit 150.00 EUR by 15 March\nTotal 900.00 EUR'],303:['Flowers.txt','Green Stem\nTwelve tables\nNo deposit\nTotal 380.00 EUR'],304:['Cake.txt','Oven and Co\nThree layers\nNo deposit\nTotal 260.00 EUR']}},
];
export function createLend({file='',now=Date.now,minutes=30,most=400}={}){
  let all=[];try{if(file)all=JSON.parse(fs.readFileSync(file,'utf8'))}catch{}
  const save=()=>{if(file)try{fs.writeFileSync(file+'.tmp',JSON.stringify(all),{mode:0o600});fs.renameSync(file+'.tmp',file)}catch(e){console.error('lend: '+e.code)}};
  const no=(why,more)=>[403,{ok:false,why,...more}], gone=[403,{ok:false,gone:true}], over=l=>l.back||l.until<=now(), folderOf=l=>FOLDERS.find(f=>f.id===l.folder);
  // Papers read together are one line for the lender. What was asked is never kept.
  const note=(l,e)=>{const last=l.log.at(-1);if(e.read&&last?.read&&now()-last.at<6000){if(!last.read.includes(e.read))last.read.push(e.read)}else{l.log.push({...e,...(e.read?{read:[e.read]}:{}),at:now()});l.log=l.log.slice(-20)}save()};
  return function lend({method,url,link,owner,body}){
    if(method==='GET'&&url==='/lend/folders')return [200,{ok:true,next:NEXT,folders:FOLDERS.map(f=>({id:f.id,name:f.name,ideas:f.ideas,papers:Object.values(f.papers).map(p=>p[0])}))}];
    if(method==='POST'&&url==='/lend/new'){
      const from=typeof body?.from==='string'?body.from.trim():'';if(!NAME.test(from))return [400,{ok:false,why:'Type a first name, in letters only.'}];
      if(!FOLDERS.some(f=>f.id===body.folder))return [400,{ok:false,why:'Choose one folder.'}];
      if(!HASH.test(body.link)||!HASH.test(body.owner)||body.link===body.owner||all.some(l=>[l.link,l.owner].some(h=>h===body.link||h===body.owner)))return [400,{ok:false,why:'That link could not be made.'}];
      all=all.filter(l=>l.until>now()-600000);if(all.filter(l=>!over(l)).length>=most)return [429,{ok:false,why:'Too many are lent right now. Try again in a few minutes.'}];
      const l={from,folder:body.folder,link:body.link,owner:body.owner,until:now()+minutes*60000,log:[]};all.push(l);save();return [200,{ok:true,until:new Date(l.until).toISOString()}]}
    if(url==='/lend/mine'||url==='/lend/back'){
      const l=HASH.test(owner)&&all.find(l=>l.owner===owner);if(!l)return gone;
      if(url==='/lend/back'){if(method!=='POST')return no('Not that.');if(!over(l)){l.back=true;save()}return [200,{ok:true}]}
      return [200,{ok:true,from:l.from,folder:folderOf(l).name,id:l.folder,until:new Date(l.until).toISOString(),...(over(l)?{ended:l.back?'back':'time'}:{}),log:l.log.slice(-6)}]}
    const l=HASH.test(link)&&all.find(l=>l.link===link);if(!l||over(l))return gone;const f=folderOf(l);
    if(method==='GET'&&url==='/lend/jobs'){if(!l.log.length)note(l,{came:true});return [200,{ok:true,giver:l.from,to:'a friend',until:new Date(l.until).toISOString(),folder:f.name,jobs:[]}]}
    if(method==='GET'&&url==='/lend/files')return [200,{ok:true,folder:f.name,files:Object.entries(f.papers).map(([id,[name]])=>({id,name}))}];
    const id=method==='GET'&&/^\/lend\/files\/(\d{1,20})$/.exec(url)?.[1],p=id&&Object.hasOwn(f.papers,id)&&f.papers[id];
    if(p){note(l,{read:p[0]});return [200,{ok:true,name:p[0],data:Buffer.from(p[1]).toString('base64')}]}
    note(l,{no:id?(id===NEXT.id?NEXT.name:'something else'):url==='/lend/key'?'login':'change'});return no(l.from+' did not lend that.');
  };
}
