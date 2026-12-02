import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {spawn} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
const repo=path.resolve(import.meta.dirname,'../..');
const core=process.env.JMAKE_ROOT??path.resolve(repo,'../jmake');
const cli=path.join(core,'bin/jmake.mjs');
const evidence=path.resolve(process.env.JMAKE_G4_EVIDENCE??path.join(repo,'evidence/core-integration'));
async function fixture(t,name){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),`jmake-p5-${name}-中文 '$-`));const records=[];
 const put=async(file,value)=>{await fs.mkdir(path.dirname(path.join(root,file)),{recursive:true});await fs.writeFile(path.join(root,file),value)};
 const run=async(program,args,options={})=>{const started=new Date().toISOString();const result=await new Promise((resolve,reject)=>{const child=spawn(program,args,{cwd:root,...options,stdio:['ignore','pipe','pipe']});let stdout='',stderr='';child.stdout.on('data',v=>stdout+=v);child.stderr.on('data',v=>stderr+=v);child.on('error',reject);child.on('close',(code,signal)=>resolve({pid:child.pid,code,signal,stdout,stderr}))});records.push({program,args,cwd:root,started,finished:new Date().toISOString(),...result});return result};
 const cmd=args=>run(process.execPath,[cli,'-P',root,...args]);
 t.after(async()=>{const dest=path.join(evidence,name);await fs.mkdir(dest,{recursive:true});await fs.writeFile(path.join(dest,'commands.json'),JSON.stringify({root,records},null,2));});
 const install=async(name,source='tgz',extra='')=>{
  assert.equal(name,'jmake-pyocd');
  const dir=repo;
  const packageName='@wmem/'+name;let location;
  if(source==='git'){const r=ok(await run('git',['-C',dir,'rev-parse','HEAD']));location='git+file://'+dir+'#'+r.stdout.trim()}
  else{const r=ok(await run('npm',['pack',dir,'--pack-destination',root,'--json']));location=path.join(root,JSON.parse(r.stdout)[0].filename)}
  await put('jmake.js',`export const install={modules:{${JSON.stringify(packageName)}:${JSON.stringify(location)}}};${extra}`);ok(await cmd(['install','--json']));
  const entry=path.join(root,'.jmake/modules/node_modules',packageName,name==='jmake-pyocd'?'dist/index.js':'src/index.js');return import(pathToFileURL(entry).href);
 };
 return {root,put,run,cmd,install,save:async(name,value)=>{await fs.mkdir(path.join(evidence,name),{recursive:true});await fs.writeFile(path.join(evidence,name,'observations.json'),JSON.stringify(value,null,2))}};
}
function ok(r){assert.equal(r.code,0,r.stdout+r.stderr);return r}
const pyConfig={chip:'offline-only',image:{file:'image.bin',format:'bin',address:0x8000000},memory:{start:0x8000000,size:4}};
test('PY tgz CLI check validates BIN full range and empty files before backend import or hooks',async t=>{
 const f=await fixture(t,'pyocd-bin'),api=await f.install('jmake-pyocd','tgz',`export const pyocd=${JSON.stringify(pyConfig)};export const beforeBuild=()=>{throw Error('NO_HOOK')}`);await f.put('image.bin',Buffer.from([1,2,3,4]));let r=JSON.parse(ok(await f.cmd(['pyocd','flash','--check','--json'])).stdout);assert.equal(r.status,'PASS');assert.deepEqual(r.segments,[{address:0x8000000,size:4}]);const bad=await f.cmd(['pyocd','flash','--check','--address',String(0x8000001),'--json']);assert.notEqual(bad.code,0);assert.match(bad.stdout,/超出配置/);assert.doesNotMatch(bad.stdout,/No module named/);await f.put('image.bin','');await assert.rejects(api.flash(pyConfig,{projectDir:f.root}),/镜像为空/);
});
function elf(bits,big,{paddr=0x8000000,vaddr=0x9000000,length=4,memsize=4,kind=1}={}){const x=Buffer.alloc(bits===32?88:124),write=(offset,value,width)=>{if(width===8)(big?x.writeBigUInt64BE:x.writeBigUInt64LE).call(x,BigInt(value),offset);else(big?x.writeUInt32BE:x.writeUInt32LE).call(x,value,offset)},w16=(o,v)=>(big?x.writeUInt16BE:x.writeUInt16LE).call(x,v,o);x.set([127,69,76,70,bits===32?1:2,big?2:1,1]);if(bits===32){write(28,52,4);w16(42,32);w16(44,1);[kind,84,vaddr,paddr,length,memsize,5,4].forEach((v,i)=>write(52+i*4,v,4));x.set([9,8,7,6],84)}else{write(32,64,8);w16(54,56);w16(56,1);write(64,kind,4);write(68,5,4);[120,vaddr,paddr,length,memsize,4].forEach((v,i)=>write(72+i*8,v,8));x.set([9,8,7,6],120)}return x}
test('PY fixed Git ELF32/64 both endianness use physical PT_LOAD, reject truncated/empty/last-byte out of range',async t=>{
 const f=await fixture(t,'pyocd-elf'),api=await f.install('jmake-pyocd','git');for(const bits of [32,64])for(const big of [false,true]){const cfg={...pyConfig,image:'image.elf'};await f.put('image.elf',elf(bits,big));assert.deepEqual((await api.check(cfg,{projectDir:f.root})).segments,[{address:0x8000000,size:4}]);for(const options of [{paddr:0x8000001},{length:0},{length:5},{kind:4},{memsize:3}]){await f.put('image.elf',elf(bits,big,options));await assert.rejects(api.check(cfg,{projectDir:f.root}))}await f.put('image.elf',elf(bits,big).subarray(0,30));await assert.rejects(api.check(cfg,{projectDir:f.root}),/截断/)}
});
test('PY worker credentials reject same request ID with wrong operation rather than signing flash success',async t=>{
 const f=await fixture(t,'pyocd-operation'),api=await f.install('jmake-pyocd');await f.put('image.bin',Buffer.from([1,2,3,4]));const context={projectDir:f.root,exec:async(program,args)=>{const request=JSON.parse(await fs.readFile(args[args.indexOf('--config')+1]));return {code:0,stdout:'JMAKE_RESULT '+JSON.stringify({request_id:request.request_id,operation:'reset',status:'PASS'})+'\n',stderr:''}}};await assert.rejects(api.flash(pyConfig,context),/操作|operation|身份/);
});
test('PY worker FAIL probes with exit zero cannot become successful result',async t=>{
 const f=await fixture(t,'pyocd-probes-receipt'),api=await f.install('jmake-pyocd');const context={projectDir:f.root,exec:async(program,args)=>{const request=JSON.parse(await fs.readFile(args[args.indexOf('--config')+1]));return {code:0,stdout:'JMAKE_RESULT '+JSON.stringify({request_id:request.request_id,operation:'probes',status:'FAIL',error:'injected backend failure'})+'\n',stderr:''}}};await assert.rejects(api.probes({},context));
});
test('PY validation blocks cache/connect/target conflicts before exec, unknown receipt cannot reuse PASS report',async t=>{
 const f=await fixture(t,'pyocd-receipts'),api=await f.install('jmake-pyocd');let calls=0;const ctx={projectDir:f.root,exec:async(program,args)=>{calls++;const request=JSON.parse(await fs.readFile(args[args.indexOf('--config')+1]));const dir=path.join(request.report_dir,'flash-'+request.request_id);await fs.mkdir(dir,{recursive:true});await fs.writeFile(path.join(dir,'result.json'),JSON.stringify({request_id:request.request_id,operation:'flash',status:'PASS'}));return {code:0,stdout:'lost receipt\n',stderr:''}}};
 for(const config of [{...pyConfig,connect:'halt'},{...pyConfig,pyocd:{'cache.enable_memory':true}},{...pyConfig,pyocd:{target_override:'other'}}])await assert.rejects(api.verify(config,ctx));assert.equal(calls,0);await f.put('image.bin',Buffer.from([1,2,3,4]));await assert.rejects(api.flash(pyConfig,ctx),e=>e.result.status==='UNKNOWN'&&e.result.physical_status==='PASS');assert.equal(calls,1);assert.deepEqual(await fs.readdir(path.join(f.root,'build/pyocd/.requests')),[]);
});
const workerScript=String.raw`
import sys,json,importlib.util,types,pathlib
worker_file,request_file,operation,mode=sys.argv[1:]
spec=importlib.util.spec_from_file_location('review_worker',worker_file);w=importlib.util.module_from_spec(spec);spec.loader.exec_module(w)
c=json.loads(pathlib.Path(request_file).read_text());events=[];data=pathlib.Path(c['artifacts']['bin']).read_bytes();start=c['download']['address']
class Target:
 def reset_and_halt(self):events.append('reset_and_halt')
 def halt(self):events.append('halt')
 def reset(self):events.append('reset')
 def read_memory_block8(self,address,size):
  events.append(['read',address,size]);b=list(data[address-start:address-start+size]);assert len(b)==size
  if mode=='mismatch':b[0]^=1
  return b
class Session:
 target=Target()
 def __enter__(self):events.append('open');return self
 def __exit__(self,*exc):events.append('close')
class Connector:
 @staticmethod
 def get_all_connected_probes(**kwargs):events.append(['enumerate',kwargs]);return [types.SimpleNamespace(unique_id='OFFLINE-REVIEW',description='fake')]
 @staticmethod
 def session_with_chosen_probe(**kwargs):events.append(['connect',kwargs]);assert kwargs['connect_mode']==('halt' if operation=='flash' else 'attach');return Session()
class Programmer:
 def __init__(self,session,**kwargs):events.append(['program-options',kwargs]);assert kwargs['chip_erase']=='sector'
 def program(self,filename,**kwargs):events.append(['program',filename,kwargs])
try:r=w.execute(c,operation,connector=Connector,programmer=Programmer);code=0
except w.OperationError as e:r=e.result;code=e.code
assert 'close' in events
if operation in ['verify','readback']:
 assert all(not isinstance(v,list) or v[0] not in ['program','program-options'] for v in events)
 assert all(v not in ['halt','reset','reset_and_halt'] for v in events if isinstance(v,str))
if mode=='mismatch':
 assert code and r['status']=='FAIL';assert r['attempts'][0]['first_mismatch_address']==start
else:assert r['status']=='PASS'
r['request_id']=c['request_id'];r['operation']=operation;r['review_events']=events
print('JMAKE_RESULT '+json.dumps(r));sys.exit(code)
`;
test('PY installed real worker with independent fake connector performs reads, flash and failure cleanup',async t=>{
 const f=await fixture(t,'pyocd-worker'),api=await f.install('jmake-pyocd');await f.put('image.bin',Buffer.from([1,2,3,4]));await f.put('offline_worker.py',workerScript);
 for(const operation of ['verify','readback','flash'])for(const mode of ['good','mismatch']){const ctx={projectDir:f.root,exec:async(program,args)=>f.run('python3',['offline_worker.py',args[1],args[3],args[4],mode])};
  if(mode==='mismatch')await assert.rejects(api.execute(operation,pyConfig,ctx),e=>e.result.status==='FAIL'&&e.result.attempts[0].first_mismatch_address===0x8000000);else{const r=await api.execute(operation,pyConfig,ctx);assert.equal(r.status,'PASS');assert.ok(r.review_events.some(e=>Array.isArray(e)&&e[0]==='read'));assert.equal(r.attempts[0].verified,true)}}
});
test('PY real prepared SDK interfaces are importable without enumeration or probe connection',async t=>{
 const f=await fixture(t,'pyocd-sdk'),api=await f.install('jmake-pyocd');
 const python=process.env.JMAKE_PYOCD_REVIEW_PYTHON??(await api.prepareRuntime({}, {paths:{projectDir:f.root},async exec(program,args){return ok(await f.run(program,args))}})).python;const r=ok(await f.run(python,['-B','-c',`import pyocd,inspect,json;from pyocd.core.session import Session;from pyocd.core.helpers import ConnectHelper;from pyocd.flash.file_programmer import FileProgrammer;print(json.dumps({'version':pyocd.__version__,'Session':str(inspect.signature(Session)),'program':str(inspect.signature(FileProgrammer.program)),'connect':str(inspect.signature(ConnectHelper.session_with_chosen_probe)),'hardwareCalls':0}))`]));const result=JSON.parse(r.stdout);assert.equal(result.version,'0.46.1');assert.match(result.program,/file/);await f.save('pyocd-sdk',result);
});
test('PY standalone cancellation drains worker process group and never signs lost physical PASS receipt',async t=>{
 const f=await fixture(t,'pyocd-cancel'),api=await f.install('jmake-pyocd');await f.put('image.bin',Buffer.from([1,2,3,4]));await f.put('fake-python',String.raw`#!/usr/bin/env python3
import os,sys,json,pathlib,signal,time,subprocess
request=pathlib.Path(sys.argv[sys.argv.index('--config')+1]);c=json.loads(request.read_text());signal.signal(signal.SIGTERM,signal.SIG_IGN)
report=pathlib.Path(c['report_dir'])/('flash-'+c['request_id']);report.mkdir();(report/'result.json').write_text(json.dumps({'request_id':c['request_id'],'operation':'flash','status':'PASS'}))
child=subprocess.Popen([sys.executable,'-c',"import time,signal;signal.signal(signal.SIGTERM,signal.SIG_IGN);time.sleep(60)"],stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
pathlib.Path('entered.json').write_text(json.dumps({'worker':os.getpid(),'child':child.pid,'request':str(request)}))
while True:time.sleep(.05)
`);await fs.chmod(path.join(f.root,'fake-python'),0o700);const abort=new AbortController();const running=api.flash({...pyConfig,python:path.join(f.root,'fake-python')},{projectDir:f.root,signal:abort.signal});const caught=running.then(()=>({success:true}),error=>({error}));let entered;
 for(let i=0;i<500;i++){try{entered=JSON.parse(await fs.readFile(path.join(f.root,'entered.json')));break}catch{}await delay(10)}assert.ok(entered);abort.abort();const {error,success}=await caught;assert.equal(success,undefined);assert.equal(error.code,130);assert.equal(error.result.status,'CANCELLED');assert.equal(error.result.physical_status,'PASS');assert.deepEqual(await fs.readdir(path.join(f.root,'build/pyocd/.requests')),[]);
 const states={};for(const pid of [entered.worker,entered.child]){let state;for(let i=0;i<300;i++){try{state=(await fs.readFile('/proc/'+pid+'/stat','utf8')).split(') ')[1].split(' ')[0]}catch{state='gone'}if(state==='gone'||state==='Z')break;await delay(10)}states[pid]=state;assert.ok(state==='gone'||state==='Z','worker group must be inactive')}await f.save('pyocd-cancel',{entered,states,status:error.result.status,physical_status:error.result.physical_status});
});
test('PY explicit installed Installer prepares an isolated real SDK environment and offline CLI uses it',async t=>{
 const f=await fixture(t,'pyocd-installer');await f.install('jmake-pyocd','tgz',`export const pyocd=${JSON.stringify(pyConfig)};`);const cache=process.env.JMAKE_PYOCD_REVIEW_CACHE??path.join(repo,'.cache/uv-cache');const python=process.env.JMAKE_PYOCD_INSTALL_PYTHON??'python3';const code=await fs.readFile(path.join(f.root,'jmake.js'),'utf8');await f.put('jmake.js',code.replace('}};',`},pyocd:${JSON.stringify({cacheDir:cache,python})}};`));ok(await f.cmd(['install','--json']));const runtime=JSON.parse(await fs.readFile(path.join(f.root,'.jmake/pyocd/runtime.json')));assert.equal(runtime.status,'ready');assert.equal(runtime.versions[1],'0.46.1');assert.ok(runtime.python.startsWith(f.root+path.sep));await f.put('image.bin',Buffer.from([1,2,3,4]));assert.equal(JSON.parse(ok(await f.cmd(['pyocd','flash','--check','--json'])).stdout).status,'PASS');const inspected=JSON.parse(ok(await f.run(runtime.python,['-B','-c',"import sys,pyocd,json;print(json.dumps({'prefix':sys.prefix,'version':pyocd.__version__,'hardwareCalls':0}))"])).stdout);assert.equal(inspected.prefix,path.join(f.root,'.jmake/pyocd'));await f.save('pyocd-installer',{runtime,inspected});
});
