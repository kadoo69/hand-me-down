#!/usr/bin/env node
// node gift.mjs give <id> | back <id> | list      Settings: TEMPLATE, CHECKPOINT, TARGET_LABEL
import {flyDriver} from './fly.mjs'; import {give,takeBack,list} from './maker.mjs';
const [cmd,id]=process.argv.slice(2), {TEMPLATE,CHECKPOINT,TARGET_LABEL='giver'}=process.env, fly=flyDriver(), t=Date.now();
try{
  if(cmd==='give'&&id){const g=await give({fly,template:TEMPLATE,checkpoint:CHECKPOINT,name:'gift-'+id,id,targetLabel:TARGET_LABEL});console.log('Given: '+g.name+' in '+((Date.now()-t)/1000).toFixed(1)+' s')}
  else if(cmd==='back'&&id){const r=await takeBack({fly,id});console.log('Taken back: '+(r.name||id)+' in '+(r.ms/1000).toFixed(1)+' s')}
  else if(cmd==='list'){for(const g of await list({fly})) console.log(g.id+'  '+(g.name||'no copy found'))}
  else{console.log('node gift.mjs give <id> | back <id> | list');process.exitCode=1}
}catch(e){console.error(e.message);for(const c of e.cleanupErrors||[])console.error('Cleanup failed: '+c.message);process.exitCode=1}
