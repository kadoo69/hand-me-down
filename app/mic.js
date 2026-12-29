// Out loud: press once and talk. It stops by itself when you do, or after eight seconds.
export const canHear=()=>!!(navigator.mediaDevices&&window.MediaRecorder);
export function mic(button,{may,deny,begin,send,done,url='/api/voice',token=()=>'',headers={}}){let rec=null;
 button.onclick=async()=>{if(rec)return rec.stop();if(!may())return;hush();out=out||new AudioContext();out.resume();let m;try{m=await navigator.mediaDevices.getUserMedia({audio:true})}catch{return deny()}
 const type=['audio/webm','audio/mp4'].find(t=>MediaRecorder.isTypeSupported(t)),bits=[],a=new AudioContext(),n=a.createAnalyser(),d=new Float32Array(n.fftSize),s=performance.now();let spoke=0,quiet=s;a.createMediaStreamSource(m).connect(n);const r=rec=new MediaRecorder(m,type?{mimeType:type}:{});
 const look=setInterval(()=>{n.getFloatTimeDomainData(d);const t=performance.now(),loud=Math.sqrt(d.reduce((t,x)=>t+x*x,0)/d.length)>.015;if(loud){spoke=spoke||t;quiet=t}if(t-s>8000||spoke&&t-spoke>400&&t-quiet>1000)r.state==='recording'&&r.stop()},80);
 r.ondataavailable=e=>e.data.size&&bits.push(e.data);r.onstop=async()=>{clearInterval(look);m.getTracks().forEach(t=>t.stop());a.close();rec=null;button.classList.remove('on');button.setAttribute('aria-pressed','false');send();let x;try{x=await(await fetch(url,{method:'POST',headers:{...headers,'x-turn':token(),'content-type':(r.mimeType||'audio/webm').split(';')[0]},body:new Blob(bits)})).json()}catch{x={say:'You seem to be offline.'}}done(x)};
 r.start();button.classList.add('on');button.setAttribute('aria-pressed','true');begin()}}
// The answer, out loud, only for a question that was asked out loud. The press that opened the microphone also lets the page make a sound.
let out=null,playing=null,turn=0;
export const hush=()=>{turn++;try{playing?.stop()}catch{}playing=null};
addEventListener('keydown',e=>{if(e.key==='Escape')hush()});
async function play(id,headers){const mine=++turn;try{const r=await fetch('/api/aloud/'+id,{headers});if(!r.ok)return false;const b=await out.decodeAudioData(await r.arrayBuffer());if(mine!==turn)return true;const s=out.createBufferSource();s.buffer=b;s.connect(out.destination);s.onended=()=>{if(playing===s)playing=null};playing=s;s.start();return true}catch{return false}}
// A screen reader would read the same words at the same time, so it stays quiet here, unless the sound does not come.
export function sayAloud(box,id,show,headers={}){if(!id||!out)return show();box.setAttribute('aria-live','off');show();const h=box.firstElementChild;play(id,headers).then(ok=>{box.setAttribute('aria-live','polite');if(!ok&&box.firstElementChild===h)box.replaceChildren(...[...box.children].map(c=>c.cloneNode(true)))})}
