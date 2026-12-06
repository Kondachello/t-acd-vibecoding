import test from 'node:test'
import assert from 'node:assert/strict'
process.env.DB=':memory:'
process.env.CONTEXT='32000'
process.env.GATEWAY='http://mock'
process.env.MODEL='main'
process.env.SUMMARY_MODEL='small'
const {answer,gateway}=await import('./agent.mjs')
const {tools,sql,recall,connect}=await import('./tools.mjs')
test('native tool round and persistent retrieval',async()=>{
  let count=0
  global.fetch=async(url,opts)=>{
    const p=JSON.parse(opts.body)
    if(count++)assert.equal(p.messages.at(-1).tool_call_id,'a')
    return Response.json({usage:{total_tokens:100},choices:[{message:count===1?
      {role:'assistant',tool_calls:[{id:'a',type:'function',function:{name:'remember',arguments:'{"body":"Москва"}'}}]}:
      {role:'assistant',content:'ok'}}]})
  }
  assert.equal(await answer('запомни',''),'ok')
  assert.equal(recall('Москва')[0].body,'Москва')
  assert.equal(sql('SELECT sum(tokens) n FROM usage').get().n,200)
})
test('compact shared telegram history',async()=>{
  sql('INSERT INTO jobs(source,prompt,result) VALUES(?,?,?)').run('tg','a','x'.repeat(28000))
  const routes=[]
  global.fetch=async(_,o)=>{
    routes.push(JSON.parse(o.body).model)
    return Response.json({choices:[{message:{role:'assistant',content:'summary'}}]})
  }
  await answer('continue','')
  assert.deepEqual(routes,['small','main'])
})
test('budget stops request',async()=>{
  process.env.DAILY_USD='0'
  await assert.rejects(gateway([]),/budget/)
})
test('MCP handshake and call',async()=>{
  const methods=[]
  global.fetch=async(_,o)=>{
    const {method}=JSON.parse(o.body)
    methods.push(method)
    return Response.json({result:method==='tools/list'?{tools:[{name:'demo',inputSchema:{type:'object'}}]}:'done'})
  }
  await connect('http://mock',0)
  assert.equal(await tools.get('m0_demo').run({}),'done')
  assert.deepEqual(methods,['initialize','notifications/initialized','tools/list','tools/call'])
})
test('past reminder rejected',()=>{
  assert.throws(()=>tools.get('remind').run({at:'2000-01-01'}))
})
