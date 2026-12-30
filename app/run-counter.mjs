// Starts the giver's counter. With REPO=owner/name, or that text in DIR/repo, it changes real GitHub files through the Fly connector. Without it, local files.
// LOCAL_NAME is only for running on one laptop, where there is no Fly to say who is calling.
import fs from 'node:fs'; import {createCounter} from './counter.mjs'; import {giftBook} from './gifts.mjs'; import {repoSettings} from './store.mjs'; import {boxFiles} from './folder.mjs'; import {boxList} from './box-list.mjs'; import {workosCodes} from './door.mjs'; import {BASE} from './page-gift.mjs'; import {createLend} from './lend.mjs';
const {DIR='./data',LOCAL_NAME,PORT=0}=process.env, bakery=JSON.parse(fs.readFileSync(new URL('./site.json',import.meta.url),'utf8')), firstSite=site=>site==='page'?BASE:bakery;
const files=boxFiles(), book=giftBook(DIR,{firstSite,files,listed:process.env.LIST!=='off',github:await repoSettings(DIR)});
// LIST=off writes nothing to Box.
if(process.env.LIST!=='off'){const tell=boxList({dir:DIR,book,files});tell();setInterval(tell,10000).unref()}
// LENDS is the name of the public page, the only one whose visitors may lend the made-up folders.
const lends=process.env.LENDS||LOCAL_NAME||'hmd-copy';
const s=createCounter({gifts:async n=>{const g=await book.gifts(n);return g&&n===lends?{...g,lends:true}:g},lend:createLend({file:DIR+'/lent.json'}),codes:workosCodes(),...(LOCAL_NAME?{identify:()=>LOCAL_NAME}:{})}).listen(Number(PORT),'0.0.0.0',()=>console.log('PORT '+s.address().port));
