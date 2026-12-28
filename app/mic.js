// Out loud: press once and talk. It stops by itself when you do, or after eight seconds.
export const canHear=()=>!!(navigator.mediaDevices&&window.MediaRecorder);
export function mic(button,{may,deny,begin,send,done,url='/api/voice',token=()=>'',headers={}}){let rec=null;
 button.onclick=async()=>{if(rec)return rec.stop();if(!may())return;let m;try{m=await navigator.mediaDevices.getUserMedia({audio:true})}catch{return deny()}
 const type=['audio/webm','audio/mp4'].find(t=>MediaRecorder.isTypeSupported(t)),bits=[],a=new AudioContext(),n=a.createAnalyser(),d=new Float32Array(n.fftSize),s=performance.now();let spoke=0,quiet=s;a.createMediaStreamSource(m).connect(n);const r=rec=new MediaRecorder(m,type?{mimeType:type}:{});
 const look=setInterval(()=>{n.getFloatTimeDomainData(d);const t=performance.now(),loud=Math.sqrt(d.reduce((t,x)=>t+x*x,0)/d.length)>.015;if(loud){spoke=spoke||t;quiet=t}if(t-s>8000||spoke&&t-spoke>400&&t-quiet>1000)r.state==='recording'&&r.stop()},80);
 r.ondataavailable=e=>e.data.size&&bits.push(e.data);r.onstop=async()=>{clearInterval(look);m.getTracks().forEach(t=>t.stop());a.close();rec=null;button.classList.remove('on');button.setAttribute('aria-pressed','false');send();let x;try{x=await(await fetch(url,{method:'POST',headers:{...headers,'x-turn':token(),'content-type':(r.mimeType||'audio/webm').split(';')[0]},body:new Blob(bits)})).json()}catch{x={say:'You seem to be offline.'}}done(x)};
 r.start();button.classList.add('on');button.setAttribute('aria-pressed','true');begin()}}
