// The one step in front of a gift that only one person can open. Both pages use it. The giver's side decides everything; this only shows it.
import {el} from '/parts.js';
export function codeStep({x,headers,box,say,work=()=>{},rest=()=>{},no=()=>{},opened,over}){
  const post=async(u,b)=>{try{return await(await fetch(u,{method:'POST',headers:{...headers,'content-type':'application/json'},body:JSON.stringify(b||{})})).json()}catch{return {state:'down',why:'You seem to be offline.'}}};
  let busy=false,end=0;const HEAD={ended:'That code has ended',spent:'That code is used up',many:'No more codes for now',down:'Nothing was sent',closed:'This is locked'};
  const button=(t,c,f)=>{const b=el('button',t,c);b.type='button';b.onclick=f;return b};
  const start=(h,p,t)=>{clearTimeout(end);say(h,p);const b=button(t,'main',send);box.replaceChildren(b);return b};
  async function send(){if(busy)return;busy=true;clearTimeout(end);for(const n of box.querySelectorAll('button,input'))n.disabled=true;say('Sending a code','To '+x.mail);work();const r=await post('/api/door');rest();busy=false;
    if(r.gone||r.locked)return over(r);if(r.ok)return type('Look in your email','The code went to '+x.mail+'. It works for 10 minutes. Look in spam too.',r.ms);if(r.state==='wait')return type('Look in your email',r.why);no();
    start(HEAD[r.state]||HEAD.down,r.why,'Try again')}
  function type(h,p,ms){say(h,p);clearTimeout(end);if(ms)end=setTimeout(()=>{if(!busy)start(HEAD.ended,'Codes work once and last 10 minutes.','Send a new code')},ms);
    const f=el('form',null,'code'),i=el('input'),b=el('button','Open'),again=button('Send another code','quiet',send);i.type='text';i.inputMode='numeric';i.autocomplete='one-time-code';i.maxLength=9;i.placeholder='Six digits';i.setAttribute('aria-label','The six digit code from your email');
    const go=async()=>{const code=i.value.replace(/\D/g,'');if(busy)return;if(code.length!==6)return i.focus();busy=true;i.disabled=b.disabled=again.disabled=true;say('Checking','One moment.');work();const r=await post('/api/door/open',{code});rest();busy=false;
      if(r.gone||r.locked)return over(r);if(r.ok){clearTimeout(end);box.replaceChildren();return opened()}no();if(r.state==='closed')return start(HEAD.closed,r.why,'Try again');if(r.state==='ended'||r.state==='spent')return start(HEAD[r.state],r.why,'Send a new code');
      i.disabled=b.disabled=again.disabled=false;say(r.state==='wrong'?'That is not the code':'Not opened yet',r.why);if(r.state==='wrong')i.value='';i.focus()};
    f.onsubmit=e=>{e.preventDefault();go()};i.oninput=()=>{if(i.value.replace(/\D/g,'').length===6)go()};f.append(i,b);box.replaceChildren(f,again);i.focus()}
  if(x.sent)type('Look in your email','The code went to '+x.mail+'. Look in spam too.');else start('This is only for '+x.to,'A six digit code goes to '+x.mail+'. No password.','Send me a code');
}
