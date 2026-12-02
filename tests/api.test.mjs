import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {spawnSync} from 'node:child_process';
import {check,flash,verify,probes,commands} from '../dist/index.js';
const main=path.join(process.env.JMAKE_ROOT??path.resolve(import.meta.dirname,'../../jmake-core'),'bin/jmake.mjs');
async function fixture(t){const dir=await fs.mkdtemp(path.join(os.tmpdir(),'jmake-pyocd-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));await fs.writeFile(path.join(dir,'image.bin'),Buffer.from([1,2,3,4]));return dir}
const config={chip:'fixture-only',image:{file:'image.bin',format:'bin',address:0x8000000},memory:{start:0x8000000,size:4}};
test('PY1 JS与真实Python BIN校验，越界/空数据在pyOCD导入前拒绝',async t=>{
 const dir=await fixture(t),context={projectDir:dir};const result=await check(config,context);assert.equal(result.status,'PASS');assert.deepEqual(result.segments,[{address:0x8000000,size:4}]);
 await assert.rejects(flash({...config,image:{...config.image,address:0x8000001}},context),error=>/超出配置的 Flash/.test(error.message)&&!/No module named 'pyocd'/.test(error.message));
 await fs.writeFile(path.join(dir,'image.bin'),Buffer.alloc(0));await assert.rejects(check(config,context),/镜像为空/);
});
test('PY1 实际GCC ELF的物理加载段在check入口可读取，无需pyOCD/elftools',async t=>{
 const dir=await fixture(t);await fs.writeFile(path.join(dir,'main.c'),'int main(void){return 0;}');const compiled=spawnSync('gcc',['main.c','-o','host.elf'],{cwd:dir,encoding:'utf8'});assert.equal(compiled.status,0,compiled.stderr);
 const result=await check({chip:'offline-elf',image:'host.elf',memory:{start:0,size:0x10000000}},{projectDir:dir});assert.ok(result.segments.length>=1);assert.ok(result.segments.every(s=>s.address>=0&&s.size>0));
});
test('PY3 verify/readback参数与缓存冲突在执行器调用前拒绝',async()=>{
 let calls=0;const ctx={exec(){calls++;throw Error('不得连接')}};
 await assert.rejects(verify({...config,connect:'halt'},ctx),/attach/);await assert.rejects(verify({...config,pyocd:{'cache.enable_memory':true}},ctx),/缓存/);await assert.rejects(flash({...config,verify:'false'},ctx),/布尔值/);await assert.rejects(check({...config,memory:{start:0,size:0}},ctx),/正安全整数/);assert.equal(calls,0);
});
test('真实install.modules/Command帮助/配置/--check，不连接设备',async t=>{
 const dir=await fixture(t);await fs.writeFile(path.join(dir,'jmake.js'),`export const install={modules:{'@wmem/jmake-pyocd':${JSON.stringify(path.resolve(import.meta.dirname,'..'))}}};export const pyocd=${JSON.stringify(config)};export const beforeBuild=()=>{throw Error('不得Hook')};`);
 const run=args=>spawnSync(process.execPath,[main,'-P',dir,...args],{encoding:'utf8'});
 let result=run(['install']);assert.equal(result.status,0,result.stderr);result=run(['pyocd','--help']);assert.equal(result.status,0,result.stderr);assert.match(result.stdout,/probe/);
 result=run(['pyocd','flash','--check','--json']);assert.equal(result.status,0,result.stdout+result.stderr);assert.equal(JSON.parse(result.stdout).status,'PASS');assert.equal(JSON.parse(result.stdout).operation,'check');
 result=run(['pyocd','flash','--address','134217729','--check','--json']);assert.notEqual(result.status,0);assert.equal(JSON.parse(result.stdout).status,'FAIL');
});

test('PY3 worker凭据同时校验请求ID、operation和所有操作的PASS状态',async t=>{
 const dir=await fixture(t);
 const fake=answer=>({projectDir:dir,async exec(_p,args){const request=JSON.parse(await fs.readFile(args[args.indexOf('--config')+1],'utf8'));return {code:0,stderr:'',stdout:'JMAKE_RESULT '+JSON.stringify({request_id:request.request_id,operation:args.at(-1),status:'PASS',...answer})}}});
 await assert.rejects(flash(config,fake({operation:'reset'})),/请求身份或操作/);
 await assert.rejects(probes({},fake({status:'FAIL'})),error=>error.result.status==='FAIL');
 await assert.rejects(flash(config,fake({request_id:'historical'})),/请求身份或操作/);
 assert.equal((await probes({},fake({probes:[]}))).status,'PASS');
});

test('芯片查询和安装使用所选工程的解释器，不要求设备配置',async t=>{
 const dir=await fixture(t);
 const runtime=path.join(dir,'.jmake/pyocd');
 await fs.mkdir(runtime,{recursive:true});
 await fs.writeFile(path.join(runtime,'runtime.json'),'{"status":"ready"}');
 const run=commands.pyocd.run;
 for(const [args,expected] of [
  [['targets'],['list','--targets']],
  [['pack','show'],['pack','show']],
  [['pack','find','Demo'],['pack','find','Demo']],
  [['pack','install','Demo'],['pack','install','Demo']]
 ]){
  const ctx={args,paths:{projectDir:dir},options:{json:true},async exec(p,argv,options){
   assert.equal(p,path.join(runtime,'bin/python3'));
   assert.deepEqual(argv,['-m','pyocd',...expected]);
   assert.equal(options.cwd,dir);
   return {code:0,stdout:'SDK output',stderr:''};
  }};
  const result=await run(ctx);
  assert.equal(result.code,0);
  assert.equal(result.data.output,'SDK output');
 }
 for(const args of [['pack','clean'],['targets','extra'],['pack','install'],['pack','install','--clean']]){
  await assert.rejects(run({args,options:{}}),/用法/);
 }
});
