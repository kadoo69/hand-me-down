// Small pieces that both pages use.
export const $=i=>document.getElementById(i);
export const el=(t,x,c)=>{const e=document.createElement(t);if(x!=null)e.textContent=x;if(c)e.className=c;return e};
export const day=t=>new Date(t).toLocaleDateString('en-GB',{day:'numeric',month:'long'});
export const ago=t=>{const m=Math.max(0,Math.round((Date.now()-new Date(t))/60000));return m<1?'just now':m<60?m+' min ago':m<1440?Math.round(m/60)+' h ago':Math.round(m/1440)+' days ago'};
export const phone=()=>matchMedia('(max-width:860px)').matches;
export const place=()=>phone()?{at:.16,floor:.66,cell:8}:{at:.5,floor:1,cell:11};
// One switch for each job, and a slider for how far a price may move. "most" is the highest percent this person may hand on.
export function picker(box,jobs,most=50){
  const got=jobs.map(j=>{const l=el('label',null,'can'),c=el('input');c.type='checkbox';c.id=box.id+'-'+j.do;c.checked=true;l.append(el('span',j.label),c);box.append(l);if(j.type!=='number')return {j,c};
    l.classList.add('has');const m=el('div',null,'most'),r=el('input'),o=el('output'),top=Math.min(most,Math.max(1,Math.floor(j.maxMove*100+1e-6)));r.type='range';r.step=top>=10?5:1;r.min=r.step;r.max=most===50?50:top;r.value=top;r.setAttribute('aria-label','Most a price can move in a day, in percent');
    const n=el('span');o.append('Up to ',n,'% a day');const t=()=>{roll(n,r.value);r.style.setProperty('--p',(r.max===r.min?100:(r.value-r.min)/(r.max-r.min)*100)+'%')};r.oninput=t;t();c.onchange=()=>{m.hidden=!c.checked;l.classList.toggle('has',c.checked)};m.append(r,o);box.append(m);return {j,c,r}});
  return ()=>got.filter(g=>g.c.checked).map(g=>({do:g.j.do,...(g.r?{percent:Number(g.r.value)}:{})}));
}
// Digits that turn over like a counter. Anything that is not a digit just changes.
export function roll(n,text){text=String(text);n.className='roll';n.setAttribute('role','img');n.setAttribute('aria-label',text);
  const shape=text.replace(/\d/g,'0');if(n.dataset.shape!==shape){n.dataset.shape=shape;n.replaceChildren(...[...text].map(c=>{const i=el('i');if(/\d/.test(c))for(let k=0;k<10;k++)i.append(el('b',k));else i.append(el('b',c));return i}))}
  [...text].forEach((c,k)=>{if(/\d/.test(c))n.children[k].style.transform='translateY(-'+Number(c)*1.45+'em)'});return n}
export const each=(box,start=0)=>{[...box.children].forEach((c,i)=>c.style.setProperty('--i',start+i));box.classList.add('in')};
const yarnNow=()=>getComputedStyle(document.documentElement).getPropertyValue('--yarn').trim(), put=(b,o)=>{for(const [k,v] of Object.entries(o))b.setAttribute(k,v);return b};
// Bluma's button. "work" may throw: the button then offers another try.
export function act(words,work){const b=put(el('action-button'),{size:52,primary:yarnNow(),...words});b.action=work;return b}
// Hold to confirm, for anything that takes something away. A short tap only says how. Space and Enter can be held too.
export function hold(label,hint,done,work){const b=el('button',null,'hold'),faces=[el('span'),el('span')];b.type='button';faces[1].setAttribute('aria-hidden','true');for(const f of faces)f.append(...[label,hint,done].map(t=>el('b',t)));b.append(...faces);
  const show=i=>{for(const f of faces)[...f.children].forEach((c,k)=>c.className=k===i?'on':'')};let t=null,back=null,over=false;show(0);
  const down=()=>{if(t||over)return;clearTimeout(back);b.classList.add('down');t=setTimeout(()=>{over=true;b.classList.replace('down','done');show(2);work(b)},850)},up=()=>{if(!t||over)return;clearTimeout(t);t=null;b.classList.remove('down');show(1);back=setTimeout(()=>show(0),1600)};
  b.onpointerdown=e=>{if(e.button)return;b.setPointerCapture(e.pointerId);down()};b.onpointerup=b.onpointercancel=b.onblur=up;b.oncontextmenu=e=>e.preventDefault();
  b.onkeydown=e=>{if(e.key===' '||e.key==='Enter'){e.preventDefault();down()}};b.onkeyup=e=>{if(e.key===' '||e.key==='Enter'){e.preventDefault();up()}};return b}
export function linkbox(url,label){const box=el('div'),b=put(el('copy-button'),{size:52,'aria-label':label});b.value=url;box.append(b);
  b.addEventListener('fail',()=>{const i=el('input');i.type='text';i.readOnly=true;i.value=url;i.setAttribute('aria-label',label);box.replaceChildren(i);i.select()});return box}
