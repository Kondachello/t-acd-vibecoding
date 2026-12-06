import { promisify } from 'node:util'
import { execFile } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
export const e=process.env
const db=new DatabaseSync(e.DB||'assistant.sqlite')
db.exec(`CREATE TABLE IF NOT EXISTS jobs(id INTEGER PRIMARY KEY,source,prompt,result);
CREATE TABLE IF NOT EXISTS memory(body,v);
CREATE TABLE IF NOT EXISTS reminders(at,body);
CREATE TABLE IF NOT EXISTS usage(day,model,tokens,cost);`)
export const sql=q=>db.prepare(q)
export const auth=k=>({Authorization:'Bearer '+k})
export async function api(url,body,headers={}){
  const r=await fetch(url,{method:body?'POST':'GET',headers:{'Content-Type':'application/json',...headers},
    body:JSON.stringify(body),signal:AbortSignal.timeout(60000)})
  if(!r.ok) throw Error('HTTP '+r.status)
  return r.json()
}
export function vector(s){
  const v=Array(512).fill(0)
  for(const w of s.toLowerCase().match(/[\p{L}\d]+/gu)||[]){
    for(let i=0;i<Math.max(1,w.length-2);i++){
      let h=0
      for(const c of w.slice(i,i+3)) h=h*31+c.charCodeAt(0)
      v[h%512]++
    }
  }
  const n=Math.hypot(...v)||1
  return v.map(x=>x/n)
}
export function recall(s){
  const q=vector(s)
  return sql('SELECT * FROM memory').all().map(r=>({
    body:r.body,score:JSON.parse(r.v).reduce((a,x,i)=>a+x*q[i],0)
  })).filter(r=>r.score>0).sort((a,b)=>b.score-a.score).slice(0,4)
}
export async function box(...args){
  const r=await promisify(execFile)('docker',['exec','lab-worker','timeout','20',...args],
    {timeout:25000,maxBuffer:500000})
  return r.stdout+r.stderr
}
const read=p=>box('cat','--',p)
export async function rules(path='.'){
  const parts=(await box('realpath','-m','--',path)).trim().split('/')
  if(path!=='.') parts.pop()
  const list=[]
  while(parts.length>1){
    const f=parts.join('/')+'/AGENTS.md'
    try{list.unshift(f+'\n'+await read(f))}catch{}
    parts.pop()
  }
  return list.join('\n')
}
export async function skills(){
  const paths=await box('sh','-c','find .agents/skills .skills -name SKILL.md 2>/dev/null || true')
  const list=[]
  for(const p of paths.split('\n').filter(Boolean)){
    const meta=(await read(p)).split(/^---\s*$/m)[1]
    if(meta) list.push(p+'\n'+meta)
  }
  return list.join('\n')
}
export const tools=new Map()
function add(name,description,fields,run){
  const required=fields.split(' ').filter(Boolean)
  const properties=Object.fromEntries(required.map(k=>[k,{type:'string'}]))
  tools.set(name,{run,spec:{type:'function',function:{name,description,
    parameters:{type:'object',properties,required,additionalProperties:false}}}})
}
add('tree','Recursive listing','path',a=>box('find',a.path,'-maxdepth','6','-print'))
add('read','File or skill with applicable instructions','path',async a=>await rules(a.path)+'\n'+await read(a.path))
add('write','Replace file after checking rules','path content',a=>box('sh','-c','printf %s "$2" > "$1"','write',a.path,a.content))
add('instructions','Get rules before editing a path','path',a=>rules(a.path))
add('shell','Run isolated command','command',a=>e.SHELL_MODE==='pwsh'?box('pwsh','-Command',a.command):box('sh','-c',a.command))
add('remember','Save fact','body',a=>sql('INSERT INTO memory VALUES(?,?)').run(a.body,JSON.stringify(vector(a.body))))
add('recall','Find facts','query',a=>recall(a.query))
add('remind','One future ISO timestamp with timezone','at body',a=>{
  if(!(Date.parse(a.at)>Date.now())) throw Error('Expected future date')
  return sql('INSERT INTO reminders VALUES(?,?)').run(Date.parse(a.at),a.body)
})
const enc=encodeURIComponent
add('search','Brave web search','query',async a=>(await api('https://api.search.brave.com/res/v1/web/search?q='+enc(a.query),undefined,
  {'X-Subscription-Token':e.BRAVE_KEY})).web.results.slice(0,5).map(({title,url,description})=>({title,url,description})))
add('github','List GitHub issues and PRs','owner repo',a=>api('https://api.github.com/repos/'+enc(a.owner)+'/'+enc(a.repo)+'/issues',undefined,e.GITHUB_TOKEN?auth(e.GITHUB_TOKEN):{}))
add('external_calendar','Read external ICS feed','',async()=>{
  const r=await fetch(e.ICS_URL,{signal:AbortSignal.timeout(15000)})
  if(!r.ok) throw Error(String(r.status))
  return (await r.text()).split(/\r?\n/).filter(l=>/^(SUMMARY|DTSTART|DTEND)/.test(l))
})
const cal='https://www.googleapis.com/calendar/v3/calendars/primary/events'
add('agenda','Upcoming Google Calendar events','',()=>api(cal+'?singleEvents=true&orderBy=startTime&maxResults=10&timeMin='+enc(new Date().toISOString()),undefined,auth(e.GOOGLE_TOKEN)))
add('event','Create Google Calendar event with RFC3339 dates','summary start end',a=>api(cal,{summary:a.summary,start:{dateTime:a.start},end:{dateTime:a.end}},auth(e.GOOGLE_TOKEN)))

export async function connect(url,index){
  let session,id=0
  async function rpc(method,params,notify=false){
    const r=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json',Accept:'application/json, text/event-stream',
      ...(session?{'Mcp-Session-Id':session}:{})},
      body:JSON.stringify({jsonrpc:'2.0',id:notify?undefined:++id,method,params}),signal:AbortSignal.timeout(30000)})
    if(!r.ok) throw Error('MCP '+r.status)
    session=r.headers.get('mcp-session-id')||session
    if(notify)return
    const msg=await r.json()
    if(msg.error)throw Error(msg.error.message)
    return msg.result
  }
  await rpc('initialize',{protocolVersion:'2025-03-26',capabilities:{},clientInfo:{name:'lab',version:'1'}})
  await rpc('notifications/initialized',{},true)
  for(const t of (await rpc('tools/list',{})).tools){
    const name='m'+index+'_'+t.name
    tools.set(name,{spec:{type:'function',function:{name,description:t.description,parameters:t.inputSchema}},
      run:args=>rpc('tools/call',{name:t.name,arguments:args})})
  }
}
