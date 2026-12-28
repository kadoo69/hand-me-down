// Draws real knitting on a canvas: every stitch is two strands of yarn. Names are knitted in, so any script works.
const YARNS={cranberry:['#a3202e','#f4ecdd','#24573f'],pine:['#1f5540','#f4ecdd','#b3283a'],coal:['#3a3534','#f4ecdd','#b3283a'],
 rose:['#c9607a','#fbeee6','#7d1f38'],cream:['#efe4d2','#a3202e','#24573f'],plum:['#5b2a4c','#f4e6dc','#d0687e'],rust:['#b4532a','#f8ead8','#5a2415'],sky:['#3f6f8f','#f4ecdd','#a3202e']};
const PATTERNS={trees:[0,5],hearts:[1,6],snow:[9,6],reindeer:[7,5],cats:[8,6],plain:[]};
const MOTIFS=[
 ['0001000','0011100','0111110','1111111','0011100','0111110','1111111','0001000'],
 ['0110110','1111111','1111111','0111110','0011100','0001000'],
 ['00100','01110','11011','01110','00100'],
 ['100010','010100','001000'],
 ['1000001000','0100100010','0010110100','0001111000','1111111111','0001111000','0010110100','0100100010','1000001000'],
 ['1100','0011'],['1000','0000','0010'],
 ['1010000010100','0111000111000','0010000010000','0011000110000','0001111100000','0001111111110','0000111111111','0000111111110','0000101000101','0000101000101','0000101000101'],
 ['010001000000','011011000001','011111000001','010101000001','011111000011','001110001110','001111111110','001111111110','001111111110','001010001010','001010001010'],
 ['000010000010000','000011000110000','000011101110000','000011101110000','111101101101111','011110101011110','001111010111100','000000101000000','001111010111100','011110101011110','111101101101111','000011101110000','000011101110000','000011000110000','000010000010000'],
];
// The first seven come up by themselves. The reindeer and the cat only when somebody asks.
const USUAL=MOTIFS.slice(0,7);
const rng=s=>{let h=2166136261;for(const c of String(s))h=Math.imul(h^c.codePointAt(0),16777619);return()=>{h=Math.imul(h^h>>>15,2246822519);h=Math.imul(h^h>>>13,3266489917);return((h^=h>>>16)>>>0)/4294967296}};
const mix=(hex,k)=>{const n=parseInt(hex.slice(1),16),f=v=>Math.round(k<0?v*(1+k):v+(255-v)*k);return 'rgb('+f(n>>16)+','+f(n>>8&255)+','+f(n&255)+')'};
const calm=()=>matchMedia('(prefers-reduced-motion:reduce)').matches;
export const yarns=Object.keys(YARNS), yarnColor=y=>(YARNS[y]||YARNS.cranberry)[0];
export function knit(canvas,first){
  let o={yarn:'cranberry',seed:'',names:[],cell:8,...first},grid,cols,rows,cw,ch,full,D,run=0,shown=1,W=0,H=0;
  const g=canvas.getContext('2d');
  function stitch(color,v){
    const c=document.createElement('canvas'),w=cw*D,h=ch*D;c.width=Math.ceil(w*1.1);c.height=Math.ceil(h*2);const x=c.getContext('2d'),r=rng(color+v);
    for(const side of [-1,1]){
      x.save();x.translate(w*(.5+side*.235),h*.95);x.rotate(side*.40);
      const rx=w*.25,ry=h*.86,s=x.createLinearGradient(-rx,0,rx,0);
      s.addColorStop(0,mix(color,side<0?.13:-.05));s.addColorStop(.45,mix(color,side<0?.06:.10));s.addColorStop(1,mix(color,-.30));
      x.fillStyle=s;x.beginPath();x.ellipse(0,0,rx,ry,0,0,7);x.fill();x.clip();
      for(let i=0;i<4;i++){const a=(r()-.5)*rx*1.8;x.strokeStyle=r()>.5?mix(color,.22):mix(color,-.28);x.globalAlpha=.42;x.lineWidth=Math.max(.6,w*.035);x.beginPath();x.moveTo(a-rx*.5,-ry);x.quadraticCurveTo(a+rx*.6,0,a-rx*.2,ry);x.stroke()}
      x.restore();
    }
    return c;
  }
  function word(text,tall,max){
    const c=document.createElement('canvas'),x=c.getContext('2d',{willReadFrequently:true}),up=text.toLocaleUpperCase(),squash=cw/ch;let px=tall;
    const font=()=>{x.font='800 '+px+'px Bricolage, ui-rounded, system-ui, sans-serif'};
    for(;;){font();if(x.measureText(up).width+up.length<=max||px<7)break;px-=.5}
    const w=Math.min(max,Math.ceil([...up].reduce((s,l)=>s+x.measureText(l).width+1,0))),h=Math.ceil(px*1.1*squash);c.width=Math.max(1,w);c.height=h;font();x.scale(1,squash);x.textBaseline='alphabetic';let at=0;
    if(/^[\p{Script=Latin}\p{N}\p{P}\p{Zs}]*$/u.test(up))for(const l of up){x.fillText(l,Math.round(at),px*.92);at+=Math.round(x.measureText(l).width+1)}else x.fillText(up,0,px*.92);
    const d=x.getImageData(0,0,c.width,h).data,out=[];for(let r=0;r<h;r++){const row=[];for(let i=0;i<c.width;i++)row.push(d[(r*c.width+i)*4+3]>118?1:0);out.push(row)}
    if(px>12)for(let n=0;n<2;n++){const lone=[];out.forEach((q,r)=>q.forEach((v,i)=>{if(v&&(q[i-1]||0)+(q[i+1]||0)+(out[r-1]?.[i]||0)+(out[r+1]?.[i]||0)<2)lone.push([r,i])}));for(const [r,i] of lone)out[r][i]=0}
    while(out.length&&!out[0].some(Boolean))out.shift();while(out.length&&!out.at(-1).some(Boolean))out.pop();return out;
  }
  function plan(){
    grid=Array.from({length:rows},()=>new Uint8Array(cols));
    const last=o.names.at(-1),old=o.lines?[]:o.names.slice(0,-1).slice(-2),at=o.at||.5,see=rows*Math.min(1,at*2),big=Math.min(see*.46,cols*.46,46),blocks=[];
    for(const n of old)if(n)blocks.push({m:word(n,Math.max(9,big*.42),cols-8),cut:true});if(o.lines){const L=o.lines.filter(Boolean),room=Math.min(46,see*(o.share||.5)/Math.max(1,L.length));let tall=room;for(const l of L){let px=room;const m=word(l,px,cols-Math.round(cols*.12));tall=Math.min(tall,m.length/(cw/ch)*1.42)}for(const l of L)blocks.push({m:word(l,Math.max(8,tall),cols-Math.round(cols*.1))})}else if(last)blocks.push({m:word(last,Math.max(10,big),cols-8)});
    const gap=3,tall=blocks.reduce((s,b)=>s+b.m.length+gap,-gap);let y=Math.max(1,Math.round(rows*at-tall/2));const top=y;
    for(const b of blocks){const w=b.m[0]?.length||0,x=Math.round((cols-w)/2);b.m.forEach((r,i)=>r.forEach((v,j)=>{if(v&&grid[y+i])grid[y+i][x+j]=1}));
      if(b.cut){const s=y+Math.floor(b.m.length/2);for(let j=-3;j<w+3;j++)for(const k of [0,1])if(grid[s+k]&&x+j>=0&&x+j<cols)grid[s+k][x+j]=2}y+=b.m.length+gap}
    const r=rng(o.seed||'x'),picked=PATTERNS[o.pattern],order=picked?picked.map(i=>[0,MOTIFS[i],i]):USUAL.map((m,i)=>[r(),m,i]).sort((a,b)=>a[0]-b[0]);if(!order.length)return;
    const fill=(from,dir)=>{let at=from,i=0;for(;;){const m=order[i%order.length][1].map(s=>s.length>4?s+'0':s),c=i%2?2:1,h=m.length,s=dir>0?at:at-h+1;if(dir>0?s>=rows:s+h<=0)break;const w=m[0].length,shift=Math.floor((cols%w)/2);for(let q=0;q<h;q++)if(grid[s+q])for(let j=0;j<cols;j++)if(m[q][(j-shift+w*9)%w]==='1')grid[s+q][j]=c;at+=dir*(h+3);i++}};
    fill(top-4,-1);fill((blocks.length?y-gap:top)+3,1);
  }
  function build(){
    const b=canvas.getBoundingClientRect();W=b.width;H=b.height;if(!W||!H)return false;D=Math.min(2,devicePixelRatio||1);
    const n=o.lines?0:[...(o.names.at(-1)||'')].length;cw=Math.max(4.5,Math.min(o.cell,W/Math.max(36,n*7.5+8)));ch=cw*.82;cols=Math.ceil(W/cw);rows=Math.ceil(H/ch)+1;cw=W/cols;
    canvas.width=Math.round(W*D);canvas.height=Math.round(H*D);plan();
    full=document.createElement('canvas');full.width=canvas.width;full.height=canvas.height;const f=full.getContext('2d'),Y=YARNS[o.yarn]||YARNS.cranberry,set=Y.map(c=>[0,1,2,3].map(v=>stitch(c,v))),r=rng('jig');
    f.fillStyle=mix(Y[0],-.55);f.fillRect(0,0,full.width,full.height);
    for(let y=0;y<rows;y++)for(let x=0;x<cols;x++)f.drawImage(set[grid[y][x]][r()*4|0],(x*cw+(r()-.5)*cw*.05)*D,((y-.55)*ch+(r()-.5)*ch*.06)*D);
    return true;
  }
  function strand(x,y,t){const c=(YARNS[o.yarn]||YARNS.cranberry)[0];g.lineCap='round';g.lineJoin='round';for(const [w,k] of [[cw*.62,-.35],[cw*.42,.05]]){g.strokeStyle=mix(c,k);g.lineWidth=w*D;g.beginPath();g.moveTo(x*D,y*D);const to=o.source?.();if(to){const dy=to.y-y,sway=Math.sin(t*.6)*26;g.bezierCurveTo((x+sway)*D,(y+dy*.45)*D,(to.x-sway*1.4)*D,(y+dy*.55)*D,to.x*D,to.y*D);g.stroke();continue}for(let i=1;i<=36;i++){const q=i/36;g.lineTo((x+Math.sin(q*13+t)*(6+26*q))*D,(y+(H*(o.floor||1)-y)*q)*D)}g.stroke()}}
  function pile(k){const c=(YARNS[o.yarn]||YARNS.cranberry)[0];g.lineCap='round';g.lineJoin='round';for(const [w,s] of [[cw*.62,-.35],[cw*.42,.05]]){g.strokeStyle=mix(c,s);g.lineWidth=w*D;g.beginPath();const n=Math.max(2,Math.floor(260*k));for(let i=0;i<n;i++){const q=i/260,x=W*(.12+.76*q)+Math.cos(q*62)*W*.035,y=H*(o.floor||1)-16-Math.sin(q*62)*9-Math.sin(q*9)*5;i?g.lineTo(x*D,y*D):g.moveTo(x*D,y*D)}g.stroke()}}
  function paint(k,t=0,loose=false){ // k: how much of the cloth exists, 0 to 1
    shown=k;g.clearRect(0,0,canvas.width,canvas.height);if(!full)return;if(k>=1){g.drawImage(full,0,0);return}
    const at=k*rows,r=Math.floor(at),part=at-r,y=r*ch*D,h=ch*D,back=r%2,w=canvas.width*part;
    if(loose&&!o.source)pile(1-k);if(r>0)g.drawImage(full,0,0,full.width,Math.max(1,y),0,0,full.width,Math.max(1,y));
    if(w>1&&k>0){const sx=back?canvas.width-w:0;g.drawImage(full,sx,y,w,h,sx,y,w,h)}
    if(k>0)strand((back?W-W*part:W*part),r*ch+ch/2,t);
  }
  function play(from,to,ms,loose){const id=++run;if(calm()||!full){paint(to,0,loose);return Promise.resolve()}const s=performance.now();return new Promise(ok=>{const f=n=>{if(id!==run)return ok();const p=ms>0?Math.max(0,Math.min(1,(n-s)/ms)):1,e=p<.5?2*p*p:1-(-2*p+2)**2/2;paint(from+(to-from)*e,n/90,loose);p<1?requestAnimationFrame(f):ok()};requestAnimationFrame(f)})}
  // Re-knits in place: new stitches spread out from the ball, each one bright for a moment as it lands.
  function wave(next,ms=1500){const before=document.createElement('canvas');before.width=canvas.width;before.height=canvas.height;if(canvas.width)before.getContext('2d').drawImage(canvas,0,0);run++;gone=false;o={...o,...next};if(!build())return Promise.resolve();if(calm()||!before.width){paint(1);return Promise.resolve()}
    g.drawImage(before,0,0);shown=1;const id=++run,from=o.source?.()||{x:W/2,y:H},r=rng('wave'+performance.now()),far=Math.hypot(Math.max(from.x,W-from.x),Math.max(from.y,H-from.y)),cells=[];
    for(let y=0;y<rows;y++)for(let x=0;x<cols;x++)cells.push([Math.hypot(x*cw-from.x,y*ch-from.y)/far*.88+r()*.1,x,y]);cells.sort((a,b)=>a[0]-b[0]);
    const w=cw*D,h=ch*D,cell=c=>{const X=Math.floor(c[1]*w),Y=Math.floor(c[2]*h),w2=Math.ceil(w)+1,h2=Math.ceil(h)+1;g.drawImage(full,X,Y,w2,h2,X,Y,w2,h2);return [X,Y,w2,h2]};let lit=0,set=0;const s=performance.now();
    return new Promise(ok=>{const f=n=>{if(id!==run)return ok();const p=(n-s)/ms,e=p<1?1-(1-p)**1.7:1+(p-1);while(set<lit&&cells[set][0]<e-.07)cell(cells[set++]);while(lit<cells.length&&cells[lit][0]<=e){const q=cell(cells[lit++]);g.globalCompositeOperation='lighter';g.globalAlpha=.3;g.drawImage(full,...q,...q);g.globalAlpha=1;g.globalCompositeOperation='source-over'}if(set<cells.length)requestAnimationFrame(f);else{paint(1);ok()}};requestAnimationFrame(f)})}
  let gone=false;const redraw=()=>{run++;if(build())paint(gone?0:1,0,gone)};
  const ro=new ResizeObserver(()=>{const b=canvas.getBoundingClientRect();if(Math.abs(b.width-W)>1||Math.abs(b.height-H)>1)redraw()});ro.observe(canvas);
  document.fonts?.load('800 20px Bricolage').then(redraw,()=>{});
  redraw();
  return {wave,to(k,ms){return play(shown,k,ms)},set(n){const k=JSON.stringify(o);o={...o,...n};if(JSON.stringify(o)!==k)redraw()},make(ms=1100){gone=false;return play(0,1,ms)},unravel(ms=1900){gone=true;return play(1,0,ms,true)},stop(){ro.disconnect();run++}};
}
