import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, cpSync, existsSync, readFileSync, rmSync, writeFileSync, realpathSync, mkdirSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'

const root = fileURLToPath(new URL('../../', import.meta.url))
const pin = '.specify/feature.json'
const spec = 'specs/001-workbench-ui'
function fixture(t) {
  const dir=realpathSync(mkdtempSync(join(tmpdir(),'OneArk 检查 ')))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  for (const path of ['.specify','scripts/sdd.mjs','scripts/register-oneark.mjs','skills/oneark-dev','specs/templates',spec]) {
    cpSync(join(root,path),join(dir,path),{recursive:true,filter:f=>f!==join(root,pin)})
  }
  mkdirSync(join(dir,'docs/progress'),{recursive:true})
  writeFileSync(join(dir,'docs/progress/CURRENT.md'),'| 当前迭代 | **M1-01** |\n[任务](../../'+spec+'/tasks.md)')
  const read = p=>readFileSync(join(dir,p),'utf8')
  const write = (p,v)=>writeFileSync(join(dir,p),v)
  const env={...process.env}
  for(const key of Object.keys(env)) if(key.startsWith('SPECIFY_')) delete env[key]
  const exec=(command,args,more={})=>execFileSync(command,args,{cwd:dir,encoding:'utf8',stdio:'pipe',env:{...env,...more}})
  return {dir,read,write,exec,
    run:(mode,more)=>exec(process.execPath,['scripts/sdd.mjs',mode],more),
    kit:(name,...args)=>JSON.parse(exec('bash',['.specify/scripts/bash/'+name+'.sh','--json',...args]))}
}

test('只读状态不创建指针，显式绑定后走原生检查，旧规格不被覆盖',t=>{
  const {dir,read,run,kit}=fixture(t)
  const files=['spec','plan','tasks','acceptance'].map(name=>spec+'/'+name+'.md')
  const before=files.map(read)
  assert.match(run('status'),/001-workbench-ui/)
  assert.equal(existsSync(join(dir,pin)),false)
  run('bind')
  assert.equal(JSON.parse(read(pin)).feature_directory,spec)
  assert.equal(kit('setup-plan').IMPL_PLAN,join(dir,spec,'plan.md'))
  assert.equal(kit('setup-tasks').TASKS_TEMPLATE_CONTENT,read('specs/templates/tasks.md'))
  assert.ok(kit('check-prerequisites','--require-spec','--require-tasks','--include-tasks').AVAILABLE_DOCS.includes('tasks.md'))
  assert.deepEqual(files.map(read),before)
})

test('本机选择漂移只发提示，环境变量冲突和错误映射拒绝写入', t=>{
  const {dir,read,write,run}=fixture(t)
  write(pin,JSON.stringify({feature_directory:'specs/099-other'}))
  const before=read(pin)
  assert.match(run('status'),/099-other/)
  assert.throws(()=>run('bind',{SPECIFY_FEATURE_DIRECTORY:'specs/099-other'}),/冲突/)
  write('docs/progress/CURRENT.md','| 当前迭代 | **M1-05** |\n[任务](../../'+spec+'/tasks.md)')
  assert.throws(()=>run('bind'),/不一致/)
  assert.equal(read(pin),before)
  assert.ok(existsSync(join(dir,spec,'tasks.md')))
})

test('独立新功能复用覆盖模板，缺少任务时阻止实现，不覆盖当前功能',t=>{
  const {dir,kit,read,write}=fixture(t)
  const before=read(spec+'/tasks.md')
  const result=kit('create-new-feature','--number','901','--short-name','temp-demo','temporary case')
  assert.equal(result.SPEC_FILE,join(dir,'specs/901-temp-demo/spec.md'))
  assert.equal(read('specs/901-temp-demo/spec.md'),read('specs/templates/spec.md'))
  kit('setup-plan')
  assert.equal(read('specs/901-temp-demo/plan.md'),read('specs/templates/plan.md'))
  const template=kit('setup-tasks').TASKS_TEMPLATE_CONTENT
  assert.throws(()=>kit('check-prerequisites','--require-tasks'),/tasks.md/)
  write('specs/901-temp-demo/tasks.md',template)
  assert.equal(kit('check-prerequisites','--require-spec','--require-tasks').FEATURE_DIR,join(dir,'specs/901-temp-demo'))
  assert.equal(read(spec+'/tasks.md'),before)
})

test('模板更新只影响覆盖层，拒绝通过符号链接写入',t=>{
  const {dir,run,read,write}=fixture(t)
  const before=read(spec+'/spec.md')
  write('specs/templates/spec.md','独立样例')
  run('sync-templates')
  assert.equal(read('.specify/templates/overrides/spec-template.md'),'独立样例')
  const file=join(dir,'.specify/templates/overrides/tasks-template.md')
  rmSync(file)
  symlinkSync(join(dir,spec,'spec.md'),file)
  assert.throws(()=>run('sync-templates'),/符号链接/)
  assert.equal(read(spec+'/spec.md'),before)
})

test('在隔离副本验证可选注册，重复执行无改动，已有自定义内容受保护',t=>{
  const {read,write,exec}=fixture(t)
  const register=()=>exec(process.execPath,['scripts/register-oneark.mjs'])
  register()
  const path='.agents/skills/oneark-dev/SKILL.md'
  assert.equal(read(path),read('skills/oneark-dev/SKILL.md'))
  assert.match(register(),/新增 0/)
  write(path,'已定制')
  assert.throws(register,/未覆盖/)
  assert.equal(read(path),'已定制')
})
