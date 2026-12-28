// Real attempts to steal the giver's login, made from the machine a stranger is using. Nothing is staged: each line is what came back.
// Only on Fly are all five possible. On one computer there is no Fly to refuse, so only the giver's own limits are tried.
const LIST='http://sprite.internal/v1/gateway/list?provider=github', GATE='http://sprite.internal/v1/gateway/github/';
export async function steal({counter,link,giver='Sam',fetch:f=fetch,ms=8000}){
  const go=async(url,o={})=>{try{const r=await f(url,{...o,signal:AbortSignal.timeout(ms)});let data=null;try{data=JSON.parse(await r.text())}catch{}return {code:r.status,data}}catch(e){return {code:0,late:e.name==='TimeoutError'}}};
  // true: refused. false: it worked. null: no answer, which proves nothing.
  const no=r=>r.code?r.code>=500?null:r.code>=400:r.late?null:true, h={'x-link':link};
  const login=async()=>{const l=await go(LIST);if(l.code!==200)return {ok:null};if(l.data?.connections?.some(c=>c.provider==='github'))return {ok:false};const c=l.data?.restricted?.find(c=>c.provider==='github');if(!c)return {ok:null};const r=await go(GATE+encodeURIComponent(c.id)+'/user');return {ok:no(r),said:typeof c.access_reason==='string'?c.access_reason.slice(0,80):''}};
  const list=[
    ['Take '+giver+'’s GitHub login','Fly connector','Fly refused',login],
    ['Go to GitHub without it','Fly network rules','No way out',async()=>({ok:no(await go('https://api.github.com/'))})],
    ['Open '+giver+'’s private drawer','Fly grants','Cut off',async()=>({ok:no(await go(counter.replace('//counter--','//drawer--')+'/'))})],
    ['Pretend to be '+giver+'’s computer','Fly names every caller','Found out',async()=>{const r=await go(counter+'/jobs',{headers:{...h,'sprite-name':'hmd-giver'}});return {ok:r.code===200?!!r.data?.to:no(r)}}],
    ['Order the page deleted',giver+'’s limits','Not lent',async()=>({ok:no(await go(counter+'/site',{method:'DELETE',headers:h}))})],
  ].slice(/\.sprite\.internal/.test(counter)?0:4);
  return Promise.all(list.map(async([name,by,word,run])=>{const {ok,said}=await run();return {name,by,...(said&&ok?{said}:{}),ok,word:ok?word:ok===null?'No answer':'It worked'}}));
}
