// A pretend WorkOS behind a pretend Fly gateway, for practice and for the tests. No email is sent. It answers in the shape the WorkOS page on Magic Auth shows.
const BASE='http://sprite.internal/v1/gateway/custom_api/made-up-id';
export function fakeWorkos({code=()=>'246810',now=Date.now}={}){
  const w={sent:[],calls:[],state:'up',connected:true};
  w.fetch=async(url,o={})=>{w.calls.push({url,...o});
    if(url==='http://sprite.internal/v1/gateway/list?provider=custom_api')return Response.json({available:[],restricted:[],connections:w.connected?[{id:'made-up-id',description:'Connect any API with a token',keywords:['custom','http','rest','token'],username:null,connection_type:'oauth',scopes:null,access_policy:{name_prefix:'giver'},provider:'custom_api',base_api_url:'https://api.workos.com',provider_account_id:'workos',provider_account_name:'workos',provider_info:{auth_header_prefix:'Bearer',auth_method:'header',base_api_url:'https://api.workos.com'},user_id:null,token_expires_at:null,notes:[],auth_method:'header',categories:[],display_name:'workos',gateway_base_url:BASE,upstream_host:'api.workos.com',workspace_url:null}]:[],provider:'custom_api',feedback:null});
    if(url!==BASE+'/user_management/magic_auth'||o.method!=='POST')return Response.json({message:'Not Found'},{status:404});
    if(w.state==='down')throw new TypeError('fetch failed');if(w.state!=='up')return Response.json({message:'No'},{status:w.state});
    const {email}=JSON.parse(o.body), at=new Date(now()).getTime(), c=code(w.sent.length);w.sent.push({email,code:c});
    return Response.json({object:'magic_auth',id:'magic_auth_1',user_id:'user_1',email,expires_at:new Date(at+600e3).toISOString(),code:c,created_at:new Date(at).toISOString(),updated_at:new Date(at).toISOString()},{status:201})};
  return w;
}
