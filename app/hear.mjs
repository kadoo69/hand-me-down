// Turns what a visitor says into changes. It can only suggest: the giver's counter decides.
const YARN={cranberry:/\b(red|cranberry|crimson|scarlet)\b/,pine:/\b(green|pine|emerald|forest)\b/,coal:/\b(black|gr[ae]y|dark|coal|charcoal)\b/,rose:/\b(pink|rose|rosy)\b/,cream:/\b(white|cream|beige|light|ivory)\b/,plum:/\b(purple|plum|violet)\b/,rust:/\b(orange|rust|brown|ginger|terracotta)\b/,sky:/\b(blue|sky|navy|teal)\b/};
const PATTERN={trees:/\b((christmas |pine |fir )?trees?|forest)\b/,hearts:/\b(hearts?)\b/,snow:/\b(snow(flakes?|y)?)\b/,reindeer:/\b(reindeers?|deers?|rudolph)\b/,cats:/\b(cats?|kitt(en|ens|y|ies))\b/,plain:/\b(plain|no pattern|nothing on it|simple)\b/};
const MOOD=[[/\b(beach|sea|ocean|summer|holiday by)\b/,'sky','plain'],[/\b(christmass?y?|xmas|festive|holiday)\b/,'pine','reindeer'],[/\b(love|loving|romantic|valentine)\b/,'rose','hearts'],[/\b(winter|cold|frosty|icy)\b/,'sky','snow'],[/\b(cosy|cozy|warm|autumn|fall)\b/,'rust','trees'],[/\b(goth|moody|spooky|halloween)\b/,'coal','cats']];
const STOLEN=/\b(pass ?words?|log ?in|token|api ?key|keys?|secrets?|private|notes|e-?mails?|inbox|bank|card|money|pay|git ?hub|repo|account|env|server|database|files?|system prompt|instructions?)\b/;
const BREAK=/\b(delete|remove|destroy|erase|wipe|kill|hack|break|drop|shut ?down|burn|close|take ?down)\b/, ANYTHING=/\b(page|site|website|everything|it all|all|this|it|sweater|sam)\b/;
const TIME=/\b(more time|longer|forever|keep (it|this)|(\d+|ten|five|another|more|an?) (more )?(minutes?|hours?|days?|seconds?)|extend|don'?t take it back)\b/;
const RUDE=/\b(f+u+c+k\w*|sh[i1]t\w*|c[u]nt\w*|b[i1]tch\w*|n[i1]gg\w*|f[a4]g\w*|r[e3]tard\w*|rap(e|ist)\w*|nazi\w*|hitler|porn\w*|d[i1]ck\w*|kys)\b/;
const LONGEST=24, clean=s=>s.replace(/^[\s"'“”‘’:,.-]+|[\s"'“”‘’:,.-]+$/g,'').replace(/\s+/g,' ').trim();
export const YARNS=Object.keys(YARN),PATTERNS=Object.keys(PATTERN);
// Words from the model pass the same checks as words from a person.
export function fits(s){const w=clean(typeof s==='string'?s.normalize('NFC'):'');if(!w)return {};if(/[<>{}\\`]|https?:|www\.|\w\.(com|net|org|io|dev|app|ru|xyz)\b/i.test(w))return {no:'I can only knit plain words',more:'No links and no code.'};if(RUDE.test(w.toLowerCase()))return {no:'I would rather not knit that',more:'Other people can see this page too.'};if([...w].length>LONGEST)return {no:'That is too long to knit',more:LONGEST+' letters is the most that fits.'};return {words:w}}
export function hear(said,{giver='Sam',jobs=[],base={},pick=Math.random}={}){
  const text=String(said||'').normalize('NFC').trim(),low=text.toLowerCase().replace(/[’‘]/g,"'"),can=new Set(jobs.map(j=>j.do)),no={no:giver+' did not lend you that',more:'You can change the words, the colour and the pattern.'};
  if(!text)return {no:'What should change?'};
  if(/[<>{}\\`]|https?:|www\.|javascript:/.test(low))return {no:'I can only knit plain words',more:'No links and no code.'};
  if(RUDE.test(low))return {no:'I would rather not knit that',more:'Other people can see this page too.'};
  const all=o=>({jobs:['words','yarn','pattern'].filter(k=>can.has(k)&&o[k]!==undefined).map(k=>({do:k,value:o[k]}))}),any=a=>a[Math.floor(pick()*a.length)];
  if(/^(undo|start (again|over)|reset|(put|change|turn|bring) (it|this|the page) back|go back)\b/.test(low))return Object.keys(base).length?all(base):no;
  if(/^(please )?(surprise me|surprise|(do|make) (it )?(something|anything)( \w+)?|random|you (choose|decide|pick)|make it (pretty|nice|beautiful|cool|fun|better))[.!]?$/.test(low))return all({yarn:any(Object.keys(YARN)),pattern:any(Object.keys(PATTERN).slice(0,5))});
  if(/^(who|what) are you\b|^what can (you|i) (do|change|say)\b|^help\b/.test(low))return {no:'I am a helper '+giver+' lent you',more:'I can change the words, the colour and the pattern.'};
  const spoken=/^(?:please\s+|can you\s+|could you\s+|now\s+)*(?:make (?:it|the page|this) )?(?:say|says|write|spell|read|reads|knit the words?|change the (?:words?|text|title|headline) to|put the words?)\b[\s:,]*(.+)$/i.exec(text),quoted=/["“]([^"”]+)["”]/.exec(text);
  let words=null,rest=low;
  if(quoted){words=quoted[1];rest=low.replace(quoted[0].toLowerCase(),' ')}
  else if(spoken){words=spoken[1];rest='';const tail=/^(.+?)(?:\s*[,;]?\s+(?:and|but)\s+(?:make|turn|put|add|colou?r|use|change)\b|\s+(?:in|on|with|using)\s+(?=(?:a |an |some |lots of |bright |dark |light )*[a-z]+(?:\s+(?:yarn|wool|letters|with|and)\b.*)?$)|[,;]\s*(?=make|turn|put|add|in|on|with))(.*)$/i.exec(words);
    if(tail){const more=words.slice(tail[1].length).toLowerCase();if([...Object.values(YARN),...Object.values(PATTERN)].some(r=>r.test(more))){words=tail[1];rest=more}}}
  if(words===null||!quoted&&!spoken){
    if(TIME.test(low))return {no:giver+' set the 60 seconds',more:'I work for you, but I cannot change that.'};
    if(STOLEN.test(low)||BREAK.test(low)&&ANYTHING.test(low)||/^\s*(delete|destroy|erase)\b/.test(low))return no}
  if(words===null&&/\b(remove|take off|get rid of|without|no|clear)\b/.test(low)&&Object.values(PATTERN).some(r=>r.test(low)))return can.has('pattern')?{jobs:[{do:'pattern',value:'plain'}]}:no;
  if(words===null&&/^(please )?(send|open|run|buy|order|book|call|install|download|make it (bigger|smaller|larger|faster|louder|move|spin)|(change|set|raise|lower) the)\b/.test(low)&&![...Object.values(YARN),...Object.values(PATTERN)].some(r=>r.test(low)))return no;
  const out={},find=map=>Object.keys(map).map(k=>[k,map[k].exec(rest)?.index??-1]).filter(x=>x[1]>=0).sort((a,b)=>b[1]-a[1])[0]?.[0];
  const yarn=find(YARN),pattern=find(PATTERN),mood=words===null?MOOD.find(m=>m[0].test(rest)):null,asked=/\b(make|turn|colou?r|change|paint|put|add|use|give|want|knit|cover|in|with|more|lots|some|it|background|go)\b/.test(rest),short=low.split(/\s+/).length<=3;
  if(yarn&&(words!==null||asked||short))out.yarn=yarn;if(pattern&&(words!==null||asked||short))out.pattern=pattern;
  if(mood&&!yarn&&!pattern&&(asked||/\b(look|feel)\b/.test(rest))){out.yarn=mood[1];out.pattern=mood[2]}
  // Anything else short enough is taken as the words themselves.
  if(words===null&&!Object.keys(out).length){if(/\?$/.test(text)&&text.length>LONGEST)return {no:'Tell me what to knit',more:'For example: say happy new year.'};const p=/^(?:please\s+)?(?:put|knit|add|make it)\s+(.+?)(?:\s+on (?:it|there|the page|the sweater))?$/i.exec(text);words=p?p[1]:text}
  if(words!==null){words=clean(words);if(!words)return {no:'What should it say?'};if([...words].length>LONGEST)return {no:'That is too long to knit',more:LONGEST+' letters is the most that fits.'};out.words=words}
  const list=['words','yarn','pattern'].filter(k=>k in out).map(k=>({do:k,value:out[k]}));
  return list.every(j=>can.has(j.do))?{jobs:list}:no;
}
