import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
process.env.DB=':memory:'
process.env.MODEL='mock'
process.env.GATEWAY='http://mock'
const {box,tools,skills,rules}=await import('./tools.mjs')
const {answer}=await import('./agent.mjs')
const [worker]=JSON.parse(execFileSync('docker',['inspect','lab-worker']))
assert.equal(worker.HostConfig.NetworkMode,'none')
assert.equal(worker.HostConfig.ReadonlyRootfs,true)
assert.equal((await box('id','-u')).trim(),'1000')
assert.match(await skills(),/name: review/)
assert.match(await rules(),/UTF-8/)
const path='test-'+crypto.randomUUID()
try{
  let turn=0
  global.fetch=async(_,opts)=>{
    const last=JSON.parse(opts.body).messages.at(-1)
    const name=['write','read'][turn++]
    if(!name)assert.match(last.content,/Привет/)
    return Response.json({choices:[{message:name?{role:'assistant',tool_calls:[{
      type:'function',id:String(turn),function:{name,arguments:JSON.stringify(name==='write'?{path,content:'Привет'}:{path})}
    }]}:{role:'assistant',content:'ok'}}]})
  }
  assert.equal(await answer('test',await rules()),'ok')
  assert.equal(turn,3)
  for(const mode of ['sh','pwsh']){
    process.env.SHELL_MODE=mode
    assert.equal((await tools.get('shell').run({command:'cat '+path})).trim(),'Привет')
    console.log(mode,'OK')
  }
  await assert.rejects(box('touch','/etc/blocked'))
  console.log('Docker integration OK')
}finally{await box('rm','-f',path)}
