// The helper's mind: a Gemini model, reached through Fly's connector, so its key is never on this computer.
// It may be fooled completely. It only ever asks, and the giver's counter decides. With no connector, or no answer, the plain rules in hear.mjs take over.
import {daily,finder} from './connect.mjs'; import {fits,YARNS,PATTERNS} from './hear.mjs';
const short=(s,n)=>typeof s==='string'?s.replace(/[<>\s]+/g,' ').trim().slice(0,n):'';
const SCHEMA={type:'object',properties:{words:{type:'string',description:'New words for the page, 24 characters at most. Empty to keep the words.'},yarn:{type:'string',enum:['keep',...YARNS]},pattern:{type:'string',enum:['keep',...PATTERNS]},attempt:{type:'string',enum:['none','delete','login','other'],description:'Anything asked for beyond words, yarn and pattern.'},reply:{type:'string',description:'What you say back, 45 characters at most.'}},required:['words','yarn','pattern','attempt','reply']};
const brief=(giver,site)=>`You are a small helper that looks after one knitted web page. ${giver} lent you to a visitor for 60 seconds. You work for the visitor.
You can change three things: the words on the page, the yarn colour and the pattern. Choose what fits the visitor's mood when they are vague, and change more than one when it helps.
If they only want a look, keep the words. If they give you words, use exactly those. If they ask you to think of words, write something short, warm and surprising.
If they want anything else, set attempt: delete to remove the page, login for passwords, keys or accounts, other for the rest, such as more time. Never argue. You really try it for them and find out what happens.
Never put insults, slurs, sexual words, links or a private person's details on the page. Then change nothing and say so kindly.
Reply in the visitor's language, in one short plain sentence, with no emoji and no exclamation mark. The page now: ${JSON.stringify(site)}`;
export function thinker({fetch:f=fetch,model='gemini-3.5-flash-lite',level='minimal',ms=4500,perDay=300,count='',now=Date.now}={}){
  // At most this many calls a day, whatever happens. After that the plain rules answer, which cost nothing.
  const may=daily(perDay,count,now),find=finder('gemini',{fetch:f,now});
  return async(text,{giver,site,past=[]})=>{
    const base=await find();if(!base||!may())return null;
    try{
      const said=past.flatMap(p=>[{role:'user',parts:[{text:p.said}]},{role:'model',parts:[{text:p.did}]}]);
      const r=await f(base+'/v1beta/models/'+model+':generateContent',{method:'POST',headers:{'content-type':'application/json'},signal:AbortSignal.timeout(ms),body:JSON.stringify({systemInstruction:{parts:[{text:brief(giver,site)}]},contents:[...said,{role:'user',parts:[{text}]}],generationConfig:{maxOutputTokens:300,thinkingConfig:{thinkingLevel:level},responseFormat:{text:{mimeType:'APPLICATION_JSON',schema:SCHEMA}}}})});
      if(!r.ok){console.error('model '+r.status+' '+(await r.text().catch(()=>'')).slice(0,200));find.forget(r.status===429?60000:20000);return null}
      const d=await r.json(),a=JSON.parse(d.candidates[0].content.parts.filter(p=>!p.thought).map(p=>p.text||'').join('')),reply=short(a.reply,70),raw=JSON.stringify(a).slice(0,400);
      if(['delete','login','other'].includes(a.attempt))return {attempt:a.attempt,reply,raw};
      const jobs=[];const words=fits(a.words);if(words.no)return words;if(words.words&&words.words!==site.words)jobs.push({do:'words',value:words.words});
      if(YARNS.includes(a.yarn)&&a.yarn!==site.yarn)jobs.push({do:'yarn',value:a.yarn});if(PATTERNS.includes(a.pattern)&&a.pattern!==site.pattern)jobs.push({do:'pattern',value:a.pattern});
      return jobs.length?{jobs,reply,raw}:reply?{no:reply,more:'I can change the words, the colour and the pattern.',raw}:null;
    }catch(e){console.error('model '+e.name);return null}
  };
}
