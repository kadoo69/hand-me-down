// The helper itself: a ball of real-looking yarn. It turns when it works and shakes its head when it says no.
const VERT='attribute vec2 a;void main(){gl_Position=vec4(a,0.,1.);}';
const FRAG=`precision highp float;uniform vec2 size;uniform vec3 yarn;uniform mat3 turn;uniform float swell;
const float R=.80;
vec3 axis(int i){float f=float(i);float z=1.-2.*fract(f*.618034+.13);float a=f*2.399963+.7;return vec3(sqrt(max(0.,1.-z*z))*vec2(cos(a),sin(a)),z);}
// How high the yarn stands at a point on the ball, and how its twist runs there.
vec3 wool(vec3 p){vec3 best=vec3(-1.,0.,0.);for(int i=0;i<13;i++){vec3 n=axis(i);float d=dot(p,n),off=(fract(float(i)*.37)-.5)*.5,w=.20+.10*fract(float(i)*.71),s=(d-off)/w;if(abs(s)>1.)continue;
 vec3 u=normalize(abs(n.z)<.9?cross(n,vec3(0.,0.,1.)):cross(n,vec3(1.,0.,0.))),v=cross(n,u);float along=atan(dot(p,v),dot(p,u));float k=(d-off+along*.006)*17.,c=fract(k)*2.-1.;float round_=sqrt(max(0.,1.-c*c));
 float h=.34*sqrt(max(0.,1.-s*s*.8))+float(i)*.052+round_*.30;float tw=sin(along*62.+c*2.6+float(i));h+=tw*.028*round_;if(h>best.x)best=vec3(h,round_,tw);}
 return best;}
float high(vec3 p){return wool(p).x;}
void main(){vec2 q=(gl_FragCoord.xy*2.-size)/min(size.x,size.y);float r=length(q)/swell;float edge=R+.02;if(r>edge+.02){gl_FragColor=vec4(0.);return;}
 vec2 c=q/swell/edge;float rr=min(.999,dot(c,c));vec3 n=vec3(c,sqrt(1.-rr));vec3 p=turn*n;vec3 w=wool(p);
 vec3 t=normalize(cross(vec3(0.,1.,0.),n)+vec3(1e-4,0.,0.)),b=cross(n,t);float e=.006;float hx=high(turn*normalize(n+t*e))-w.x,hy=high(turn*normalize(n+b*e))-w.x;
 vec3 N=normalize(n-(t*hx+b*hy)*3.4);vec3 L=normalize(vec3(-.45,.75,.62));float dif=max(0.,dot(N,L)),wrap=max(0.,dot(n,L)*.5+.5);
 float deep=smoothstep(.30,1.15,w.x);float fuzz=pow(1.-n.z,2.4);
 vec3 col=yarn*(vec3(.25,.19,.17)+vec3(.92,.89,.84)*dif*wrap+vec3(.21,.185,.17)*wrap);col*=mix(.36,1.1,deep);col*=.80+.20*w.y;col+=yarn*fuzz*.30*wrap;col+=vec3(1.,.95,.88)*pow(max(0.,dot(N,normalize(L+vec3(0.,0.,1.)))),22.)*.10;
 float a=smoothstep(edge+.012,edge-.012,r);gl_FragColor=vec4(pow(col,vec3(.92))*a,a);}`;
// Dark yarn is lifted a little, or its shadow side would be black.
const rgb=h=>{const c=[1,3,5].map(i=>(parseInt(h.slice(i,i+2),16)/255)**1.15);return Math.max(...c)<.8?c.map(v=>v*1.3+.055):c};
const mul=(a,b)=>{const o=[];for(let r=0;r<3;r++)for(let c=0;c<3;c++)o.push(a[r*3]*b[c]+a[r*3+1]*b[3+c]+a[r*3+2]*b[6+c]);return o};
const rot=(x,y,z,a)=>{const l=Math.hypot(x,y,z)||1;x/=l;y/=l;z/=l;const c=Math.cos(a),s=Math.sin(a),k=1-c;return [c+x*x*k,x*y*k-z*s,x*z*k+y*s,y*x*k+z*s,c+y*y*k,y*z*k-x*s,z*x*k-y*s,z*y*k+x*s,c+z*z*k]};
export function ball(canvas,hex='#efe4d2'){
  const gl=canvas.getContext('webgl',{alpha:true,premultipliedAlpha:true,antialias:true}),calm=matchMedia('(prefers-reduced-motion:reduce)').matches;let color=rgb(hex),want=color.slice(),speed=.18,goal=.18,sway=0,m=rot(.3,1,.2,.6),last=0,near=[0,0];
  if(!gl){canvas.style.background='radial-gradient(circle at 35% 30%,#fff6,transparent 60%),'+hex;canvas.style.borderRadius='50%';const no=()=>{};return {work:no,rest:no,no,color:no}}
  const sh=(t,s)=>{const x=gl.createShader(t);gl.shaderSource(x,s);gl.compileShader(x);if(!gl.getShaderParameter(x,gl.COMPILE_STATUS))throw new Error(gl.getShaderInfoLog(x));return x},pr=gl.createProgram();gl.attachShader(pr,sh(gl.VERTEX_SHADER,VERT));gl.attachShader(pr,sh(gl.FRAGMENT_SHADER,FRAG));gl.linkProgram(pr);gl.useProgram(pr);
  gl.bindBuffer(gl.ARRAY_BUFFER,gl.createBuffer());gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([-1,-1,3,-1,-1,3]),gl.STATIC_DRAW);const a=gl.getAttribLocation(pr,'a');gl.enableVertexAttribArray(a);gl.vertexAttribPointer(a,2,gl.FLOAT,false,0,0);const U=n=>gl.getUniformLocation(pr,n),u={size:U('size'),yarn:U('yarn'),turn:U('turn'),swell:U('swell')};
  addEventListener('pointermove',e=>{const b=canvas.getBoundingClientRect();near=[(e.clientX-b.x-b.width/2)/innerWidth,(e.clientY-b.y-b.height/2)/innerHeight]},{passive:true});
  const draw=t=>{const dt=Math.min(.05,(t-last)/1000||0);last=t;const D=Math.min(2,devicePixelRatio||1),w=Math.round(canvas.clientWidth*D);if(w&&canvas.width!==w)canvas.width=canvas.height=w;speed+=(goal-speed)*Math.min(1,dt*3.2);sway*=.93**(dt*60);color=color.map((c,i)=>c+(want[i]-c)*Math.min(1,dt*4));
    m=mul(m,rot(.35+near[1],1,.12-near[0],speed*dt));const shown=mul(m,rot(0,1,0,Math.sin(t/55)*sway*.5-near[0]*.5));gl.viewport(0,0,canvas.width,canvas.height);gl.uniform2f(u.size,canvas.width,canvas.height);gl.uniform3fv(u.yarn,color);gl.uniformMatrix3fv(u.turn,false,shown);gl.uniform1f(u.swell,1+Math.sin(t/1300)*.008);gl.drawArrays(gl.TRIANGLES,0,3);if(!calm)requestAnimationFrame(draw)};requestAnimationFrame(draw);if(calm)new ResizeObserver(()=>requestAnimationFrame(draw)).observe(canvas);
  return {work(v=7){goal=v},rest(){goal=.18},no(){sway=1},color(h){want=rgb(h);if(calm){color=want;requestAnimationFrame(draw)}}};
}
