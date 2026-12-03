import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
const operations=['probes','flash','verify','readback','reset'];
const integer=(value,label,{positive=false}={})=>{if(!Number.isSafeInteger(value)||value<0||positive&&value===0)throw Error(`${label} 必须是${positive?'正':'非负'}安全整数`);return value};
async function normalize(operation,source,context={}){
 if(process.platform!=='linux')throw Error('jmake-pyocd 首版仅支持 Linux');
 if(!operations.includes(operation)&&operation!=='check')throw Error(`未知 pyocd 操作 ${operation}`);
 const config=source?.settings?{...source,...await source.settings(context)}:source??{};
 if(!config||typeof config!=='object'||Array.isArray(config))throw Error('pyocd 配置必须是对象');
 const projectDir=path.resolve(context.paths?.projectDir??context.projectDir??process.cwd());
 const frequency=integer(config.frequency??1000000,'frequency',{positive:true});
 if(config.probe!==undefined&&(typeof config.probe!=='string'||!config.probe))throw Error('probe 必须是非空字符串');
 if(config.probeType!==undefined&&!['cmsisdap','jlink'].includes(config.probeType))throw Error('probeType 只支持 cmsisdap/jlink');
 const connect=config.connect??(['verify','readback'].includes(operation)?'attach':'halt');
 if(!['attach','halt','under-reset','pre-reset'].includes(connect))throw Error('不支持的 connect 模式');
 if(['verify','readback'].includes(operation)&&connect!=='attach')throw Error('verify/readback 必须 attach，不改变运行状态');
 const verify=config.verify??true;if(typeof verify!=='boolean')throw Error('verify 必须是布尔值');
 const frequencies=config.frequencies??[frequency];if(!Array.isArray(frequencies)||!frequencies.length)throw Error('frequencies 必须是非空数组');for(const f of frequencies)integer(f,'frequency',{positive:true});
 const pyocd={'cache.enable_memory':false,'cache.read_code_from_elf':false,...config.pyocd};
 if(operation!=='probes'&&(typeof config.chip!=='string'||!config.chip))throw Error('pyocd.chip 必须是明确的目标名称');
 if(pyocd.target_override!==undefined&&pyocd.target_override!==config.chip)throw Error('pyocd.target_override 与 chip 冲突');
 if(pyocd.frequency!==undefined&&pyocd.frequency!==frequency)throw Error('pyocd.frequency 与 frequency 冲突');
 if(['verify','readback'].includes(operation)||operation==='flash'&&verify)if(pyocd['cache.enable_memory']!==false||pyocd['cache.read_code_from_elf']!==false)throw Error('实际验证必须关闭内存与 ELF 读取缓存');
 if(operation!=='probes')pyocd.target_override=config.chip;
 if(config.protocol!==undefined&&pyocd.dap_protocol!==undefined&&pyocd.dap_protocol!==config.protocol)throw Error('pyocd.dap_protocol 与 protocol 冲突');
 pyocd.frequency=frequency;pyocd.dap_protocol=config.protocol??pyocd.dap_protocol??'swd';if(!['swd','jtag'].includes(pyocd.dap_protocol))throw Error('protocol 只支持 swd/jtag');
 const worker={host:'linux',project_root:projectDir,report_dir:path.resolve(projectDir,config.reportDir??'build/pyocd'),chip:config.chip,lock_namespace:config.lockNamespace??'jmake-pyocd',debug:{probe:config.probe??null,probe_type:config.probeType,frequency,connect,protocol:pyocd.dap_protocol},pyocd,flash:{verify,frequencies},artifacts:{},memory:{}};
 if(!/^[A-Za-z0-9_-]+$/.test(worker.lock_namespace))throw Error('lockNamespace 含非法字符');
 for(const [from,to] of [['smartFlash','smart_flash'],['keepUnwritten','keep_unwritten']])if(config[from]!==undefined){if(typeof config[from]!=='boolean')throw Error(`${from} 必须是布尔值`);worker.flash[to]=config[from]}
 if(['flash','verify','readback','check'].includes(operation)){
  if(!config.memory||typeof config.memory!=='object')throw Error('镜像操作需要 memory.start/size');
  const start=integer(config.memory.start,'memory.start'),size=integer(config.memory.size,'memory.size',{positive:true});if(!Number.isSafeInteger(start+size))throw Error('memory 地址范围超出安全整数');worker.memory.flash={start,size};
  const image=typeof config.image==='string'?{file:config.image}:config.image;if(!image||typeof image.file!=='string'||!image.file)throw Error('镜像操作需要 image.file');
  const format=image.format??(path.extname(image.file).toLowerCase()==='.bin'?'bin':'elf');if(!['bin','elf'].includes(format))throw Error('image.format 只支持 bin/elf');
  worker.artifacts[format]=path.resolve(projectDir,image.file);
  if(format==='bin')worker.download={format:'bin',artifact:'bin',address:integer(image.address,'image.address')};
 }
 return {worker,python:await runtimePython(projectDir,config.python),projectDir};
}
async function runtimePython(projectDir, configuredPython) {
 if (configuredPython !== undefined) return configuredPython;
 const venv = path.join(projectDir, '.jmake/pyocd');
 try {
  const state = JSON.parse(await fs.readFile(path.join(venv, 'runtime.json'), 'utf8'));
  if (state.status !== 'ready') throw Error('项目 pyocd runtime 未就绪，请运行 jmake install');
  return path.join(venv, 'bin/python3');
 } catch (error) {
  if (error.code === 'ENOENT') return 'python3';
  throw error;
 }
}
async function standaloneExec(program,args,{cwd,signal}){
 signal?.throwIfAborted();return new Promise((resolve,reject)=>{
  const child=spawn(program,args,{cwd,detached:true,stdio:['ignore','pipe','pipe']});let stdout='',stderr='',timer;
  const kill=s=>{try{process.kill(-child.pid,s)}catch{}};
  const abort=()=>{kill('SIGTERM');timer=setTimeout(()=>kill('SIGKILL'),1000);timer.unref()};
  child.stdout.on('data',v=>stdout+=v);child.stderr.on('data',v=>stderr+=v);signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();
  const cleanup=()=>{clearTimeout(timer);signal?.removeEventListener('abort',abort)};
  child.on('error',e=>{cleanup();reject(e)});child.on('close',code=>{if(signal?.aborted)kill('SIGKILL');cleanup();if(signal?.aborted)reject(signal.reason??Error('cancelled'));else resolve({code,stdout,stderr})});
 });
}
export class PyOcdError extends Error {
 constructor(operation,result,code=1,cause){super(`pyocd ${operation} 失败：${result.error??result.status}`,{cause});this.name='PyOcdError';this.operation=operation;this.result=result;this.code=code;this.reportDir=result.report_dir}
}
export async function execute(operation,config={},context={}){
 try{context.signal?.throwIfAborted();return await runOperation(operation,config,context)}catch(error){if(error instanceof PyOcdError)throw error;throw new PyOcdError(operation,{status:context.signal?.aborted?'CANCELLED':'FAIL',stage:'configuration-or-worker',error:String(error)},context.signal?.aborted?130:1,error)}
}
async function runOperation(operation,config={},context={}){
 const {worker,python,projectDir}=await normalize(operation,config,context);context.signal?.throwIfAborted();const requests=path.join(worker.report_dir,'.requests');await fs.mkdir(requests,{recursive:true});const requestId=randomUUID(),request=path.join(requests,requestId+'.json');worker.request_id=requestId;await fs.writeFile(request,JSON.stringify(worker),{mode:0o600});
 try{
  const result=await (context.exec?context.exec(python,['-B',fileURLToPath(new URL('../runtime/worker.py',import.meta.url)),'--config',request,operation],{cwd:projectDir,stdio:'pipe',signal:context.signal,allowFailure:true}):standaloneExec(python,['-B',fileURLToPath(new URL('../runtime/worker.py',import.meta.url)),'--config',request,operation],{cwd:projectDir,signal:context.signal}));
  const lines=result.stdout.trim().split('\n'),marker=lines.findLast(line=>line.startsWith('JMAKE_RESULT '));if(!marker)throw Error('Python worker 未返回本次操作结果：'+result.stderr.trim());
  const answer=JSON.parse(marker.slice(13));if(answer.request_id!==requestId||answer.operation!==operation)throw Error('Python worker 返回了错误的请求身份或操作');if(result.code!==0||answer.status!=='PASS')throw new PyOcdError(operation,answer,result.code||1);
  for(const line of lines)if(line&&!line.startsWith('JMAKE_RESULT '))context.log?.(line);return {...answer,operation,requestId};
 }catch(error){
  if(error instanceof PyOcdError)throw error;
  let report;
  try{const current=JSON.parse(await fs.readFile(path.join(worker.report_dir,operation+'-'+requestId,'result.json'),'utf8'));if(current.request_id===requestId&&current.operation===operation)report={...current,physical_status:current.status,status:context.signal?.aborted?'CANCELLED':current.status==='PASS'?'UNKNOWN':current.status,error:String(error)}}catch{}
  throw new PyOcdError(operation,report??{status:context.signal?.aborted?'CANCELLED':'FAIL',stage:'worker',error:String(error)},context.signal?.aborted?130:1,error);
 }
 finally{await fs.rm(request,{force:true})}
}
export const probes=(config,context)=>execute('probes',config,context);
export const flash=(config,context)=>execute('flash',config,context);
export const verify=(config,context)=>execute('verify',config,context);
export const readback=(config,context)=>execute('readback',config,context);
export const reset=(config,context)=>execute('reset',config,context);
export const check=(config,context)=>execute('check',config,context);
const packUsage = 'jmake pyocd targets | pack show | pack find <型号> | pack install <型号>';
async function runPackCommand(ctx, config) {
 const [command, action, part] = ctx.args;
 if (Object.keys(ctx.options).some(key => key !== 'json')) throw Error('芯片包命令仅支持 --json');
 let args;
 if (command === 'targets' && ctx.args.length === 1) {
  args = ['list', '--targets'];
 } else if (command === 'pack' && action === 'show' && ctx.args.length === 2) {
  args = ['pack', 'show'];
 } else if (command === 'pack' && ['find', 'install'].includes(action) && ctx.args.length === 3 && part.trim() && !part.startsWith('-')) {
  args = ['pack', action, part];
 } else {
  throw Error('用法：' + packUsage);
 }
 const cwd = ctx.paths.projectDir;
 const python = await runtimePython(cwd, config.python);
 const result = await ctx.exec(python, ['-m', 'pyocd', ...args], {cwd, stdio:'pipe', signal:ctx.signal, allowFailure:true});
 if (result.stderr) process.stderr.write(result.stderr);
 if (!ctx.options.json && result.stdout) ctx.log(result.stdout.trimEnd());
 if (result.code !== 0 && result.stderr.includes('No module named pyocd')) {
  throw Error('缺少 pyOCD SDK，请在 jmake.js 中配置 install.pyocd = {} 后运行 jmake install');
 }
 return {kind:'jmake.command-result', code:result.code, data:{output:result.stdout.trimEnd(), diagnostics:result.stderr.trimEnd()}};
}
const imageOperations=new Set(['flash','verify','readback']);
const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
function downloadSelection(source={},name){
 if(!object(source))throw Error('pyocd 配置必须是对象');
 if(name!==undefined&&(typeof name!=='string'||!/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(name)))throw Error('非法下载名称 '+String(name));
 const {downloads,...common}=source;
 if(downloads===undefined){if(name!==undefined)throw Error('未配置 pyocd.downloads，无法选择 '+name);return {config:common};}
 if(!object(downloads)||![Object.prototype,null].includes(Object.getPrototypeOf(downloads)))throw Error('pyocd.downloads 必须是命名配置对象');
 const names=Object.keys(downloads);
 if(!names.length)throw Error('pyocd.downloads 至少需要一项下载配置');
 for(const key of names){
  if(!/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(key))throw Error('非法下载名称 '+key);
  if(!object(downloads[key]))throw Error('下载配置 '+key+' 必须是对象');
  if(Object.hasOwn(downloads[key],'downloads'))throw Error('下载配置不能嵌套 downloads：'+key);
 }
 if(name===undefined&&names.length!==1)throw Error('请指定下载名称，可选：'+names.join(', '));
 const selected=name??names[0];
 if(!Object.hasOwn(downloads,selected))throw Error('未知下载名称 '+selected+'，可选：'+names.join(', '));
 return {config:{...common,...downloads[selected]},name:selected};
}
/** 只选择和合并声明，不求值 settings、不读取镜像或连接设备。 */
export function selectDownload(config,name){return downloadSelection(config,name).config;}
const operationOptions={probe:{type:'string'},image:{type:'string'},address:{type:'number'},frequency:{type:'number'},verify:{type:'boolean'},check:{type:'boolean'}};
async function runDeviceCommand(ctx,source,operation,name){
 const selected=imageOperations.has(operation)?downloadSelection(source,name):{config:source};
 const config=selected.config;
 const base=config.settings?{...config,...await config.settings(ctx)}:{...config};delete base.settings;
 const merged={...base};
 for(const key of ['probe','frequency','verify'])if(ctx.options[key]!==undefined)merged[key]=ctx.options[key];
 if(ctx.options.image!==undefined||ctx.options.address!==undefined)merged.image={...(typeof base.image==='string'?{file:base.image}:base.image),...(ctx.options.image!==undefined?{file:ctx.options.image}:{}),...(ctx.options.address!==undefined?{address:ctx.options.address}:{})};
 if(ctx.options.check&&!imageOperations.has(operation))throw Error('--check 只适用镜像操作');
 const label=selected.name===undefined?{}:{download:selected.name};
 try{const result={...await execute(ctx.options.check?'check':operation,merged,ctx),...label};if(!ctx.options.json)ctx.log(JSON.stringify(result,null,2));return result;}
 catch(error){if(!(error instanceof PyOcdError))throw error;process.stderr.write(error.message+'\n');return {kind:'jmake.command-result',code:error.code,data:{...error.result,...label,operation:error.operation,error:error.message}};}
}
export const commands={
 flash:{summary:'烧录 pyocd.downloads 中指定镜像；只有一项时可省略名称',configKey:'pyocd',options:operationOptions,async run(ctx,config={}){
  if(ctx.args.length>1)throw Error('用法：jmake flash [下载名称] [--check]');
  return runDeviceCommand(ctx,config,'flash',ctx.args[0]);
 }},
 pyocd:{summary:'pyOCD probes/flash/verify/readback/reset；芯片支持：'+packUsage,configKey:'pyocd',options:operationOptions,async run(ctx,config={}){
  const operation=ctx.args[0];
  if(operation==='targets'||operation==='pack')return runPackCommand(ctx,config);
  if(!operations.includes(operation)||ctx.args.length<1||ctx.args.length>(imageOperations.has(operation)?2:1))throw Error('用法：jmake pyocd flash|verify|readback [下载名称] [--check]；probes|reset；芯片支持：'+packUsage);
  return runDeviceCommand(ctx,config,operation,ctx.args[1]);
 }}
};

async function noLinks(file){let current=path.parse(file).root;for(const part of file.slice(current.length).split(path.sep)){current=path.join(current,part);try{if((await fs.lstat(current)).isSymbolicLink())throw Error(`pyocd 安装路径不能重定向：${current}`)}catch(error){if(error.code==='ENOENT')return;throw error}}}
export async function prepareRuntime(config={},ctx){
 ctx.signal?.throwIfAborted();if(!config||typeof config!=='object'||Array.isArray(config))throw Error('install.pyocd 必须是对象');
 const root=path.resolve(ctx.paths.projectDir),venv=path.resolve(root,config.venv??'.jmake/pyocd');
 if(!venv.startsWith(root+path.sep))throw Error('pyocd venv 必须是工程内独立目录');await noLinks(venv);
 const task=async()=>{
  const python=path.join(venv,'bin/python3'),cache=path.resolve(root,config.cacheDir??'.jmake/pyocd-cache');await noLinks(cache);
  const uv=config.uv??'uv';let hasUV=false;try{await ctx.exec(uv,['--version'],{stdio:'pipe'});hasUV=true}catch{}
  const configured=await fs.access(path.join(venv,'pyvenv.cfg')).then(()=>true,()=>false);
  if(!configured){if(hasUV)await ctx.exec(uv,['--cache-dir',cache,'venv','--python',config.python??'python3',venv]);else await ctx.exec(config.python??'python3',['-m','venv',venv])}
  await fs.rm(path.join(venv,'runtime.json'),{force:true});
  const requirements=fileURLToPath(new URL('../runtime/requirements.lock',import.meta.url));
  if(hasUV)await ctx.exec(uv,['--cache-dir',cache,'pip','sync','--python',python,requirements]);
  else await ctx.exec(python,['-m','pip','install','-r',requirements]);
  const checked=await ctx.exec(python,['-c','import sys,pyocd; print(sys.version.split()[0]); print(pyocd.__version__)'],{stdio:'pipe'});
  const state={status:'ready',python,versions:checked.stdout.trim().split('\n')},temp=path.join(venv,randomUUID()+'.runtime.tmp');await fs.writeFile(temp,JSON.stringify(state,null,2)+'\n',{mode:0o600});await fs.rename(temp,path.join(venv,'runtime.json'));return state;
 };
 return ctx.withProjectLock?ctx.withProjectLock(task):task();
}
export const installers={pyocd:prepareRuntime};
