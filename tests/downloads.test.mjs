import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {spawnSync} from 'node:child_process';
import {commands,selectDownload,flash} from '../dist/index.js';
const cli=path.join(process.env.JMAKE_ROOT??path.resolve(import.meta.dirname,'../../jmake'),'bin/jmake.mjs');
const base={chip:'offline-fixture',memory:{start:0x08000000,size:0x10000},frequency:1000000};
const downloads={product:{image:{file:'product.bin',address:0x08000000}},app:{image:{file:'app.bin',address:0x08000100}}};
async function fixture(t){const root=await fs.mkdtemp(path.join(os.tmpdir(),'jmake-downloads-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));await fs.writeFile(path.join(root,'product.bin'),Buffer.from([1,2,3,4]));await fs.writeFile(path.join(root,'app.bin'),Buffer.from([5,6]));return root;}
test('选择 API 精确匹配、单项默认与覆盖，不执行 settings 或修改声明',()=>{
 let calls=0;const common=()=>{calls++;return {}},own=()=>{calls++;return {}},source={...base,settings:common,downloads:{...downloads,app:{...downloads.app,frequency:2000000,settings:own}}};
 const selected=selectDownload(source,'app');assert.equal(selected.frequency,2000000);assert.equal(selected.settings,own);assert.equal(calls,0);assert.equal(selected.downloads,undefined);assert.equal(source.downloads.app.settings,own);assert.deepEqual(selectDownload({...base,downloads:{product:downloads.product}}),{...base,...downloads.product});
 assert.equal(selectDownload({...base,image:'one.elf'}).image,'one.elf');
 for(const [config,name,pattern]of [[source,undefined,/请指定.*product.*app/],[source,'missing',/未知.*product.*app/],[source,'*',/非法/],[source,'',/非法/],[{...base,downloads:{}},undefined,/至少/],[{...base,downloads:[]},undefined,/命名配置对象/],[{...base,downloads:{a:null}},'a',/必须是对象/],[{...base,downloads:{'../bad':{}}},undefined,/非法/],[base,'product',/未配置/],[{...base,downloads:{a:{downloads:{}}}},'a',/不能嵌套/]])assert.throws(()=>selectDownload(config,name),pattern);
 assert.equal(calls,0);
});
test('两个命令入口与 verify/readback 共用选择及 CLI 覆盖；settings 只求值一次',async t=>{
 const root=await fixture(t);let common=0,selected=0;const requests=[];
 const config={...base,settings(){common++;throw Error('不应执行公共 settings')},downloads:{...downloads,app:{...downloads.app,settings(){selected++;return {frequency:2000000}}}}};
 const ctx=args=>({args,options:{json:true,frequency:3000000,check:true},paths:{projectDir:root},async exec(_program,argv){const request=JSON.parse(await fs.readFile(argv[argv.indexOf('--config')+1],'utf8'));requests.push(request);return {code:0,stdout:'JMAKE_RESULT '+JSON.stringify({request_id:request.request_id,operation:argv.at(-1),status:'PASS'}),stderr:''}}});
 for(const operation of ['flash','verify','readback']){const result=await commands.pyocd.run(ctx([operation,'app']),config);assert.equal(result.download,'app');assert.equal(result.operation,'check');}
 assert.equal((await commands.flash.run(ctx(['app']),config)).download,'app');assert.equal(selected,4);assert.equal(common,0);
 for(const request of requests){assert.equal(request.pyocd.frequency,3000000);assert.equal(request.download.address,0x08000100);assert.equal(request.artifacts.bin,path.join(root,'app.bin'));}
 let executions=0;for(const args of [[],['missing'],['app','product']])await assert.rejects(commands.flash.run({...ctx(args),async exec(){executions++;}},config));assert.equal(executions,0);assert.equal(selected,4);
});
test('实际 Python 离线检查只读取选中镜像，API 选择后可直接操作',async t=>{
 const root=await fixture(t),config={...base,downloads:{...downloads,absent:{image:{file:'does-not-exist.bin',address:0x08000000}}}},ctx={paths:{projectDir:root},args:['product'],options:{check:true,json:true}};
 const result=await commands.flash.run(ctx,config);assert.equal(result.status,'PASS');assert.equal(result.download,'product');assert.deepEqual(result.segments,[{address:0x08000000,size:4}]);
 const one=await commands.flash.run({...ctx,args:[]},{...base,downloads:{app:downloads.app}});assert.equal(one.download,'app');assert.deepEqual(one.segments,[{address:0x08000100,size:2}]);
 await assert.rejects(flash({...selectDownload(config,'product'),image:{file:'product.bin',address:0x09000000}},{projectDir:root}),/超出配置/);
});
test('真实 Core 安装插件后直接 flash，单项省略、多项必选、帮助只读和同名 Task 冲突',async t=>{
 const root=await fixture(t),config={...base,downloads};
 const write=async(value,extra='')=>fs.writeFile(path.join(root,'jmake.js'),`export const install={modules:{'@wmem/jmake-pyocd':${JSON.stringify(path.resolve(import.meta.dirname,'..'))}}};export const pyocd=${JSON.stringify(value)};${extra}`);
 const run=(...args)=>spawnSync(process.execPath,[cli,'-P',root,...args],{encoding:'utf8'});
 await write(config);let result=run('install','--json');assert.equal(result.status,0,result.stdout+result.stderr);
 for(const args of [['flash','product'],['pyocd','flash','product'],['pyocd','verify','app'],['pyocd','readback','app']]){result=run(...args,'--check','--json');assert.equal(result.status,0,result.stdout+result.stderr);assert.equal(JSON.parse(result.stdout).download,args.at(-1));}
 for(const args of [['flash'],['flash','missing'],['flash','product','app']]){result=run(...args,'--check','--json');assert.equal(result.status,1);}
 await write({...base,downloads:{product:downloads.product}});result=run('flash','--check','--json');assert.equal(result.status,0,result.stdout+result.stderr);assert.equal(JSON.parse(result.stdout).download,'product');
 await write(config,"export default({task})=>task('flash',()=>{});");result=run('flash','product','--check','--json');assert.equal(result.status,1);assert.match(result.stderr,/Command flash conflicts/);assert.match(result.stderr,/Task/);
 await write(config);await fs.rm(path.join(root,'build'),{recursive:true,force:true});result=run('flash','--help');assert.equal(result.status,0,result.stderr);await assert.rejects(fs.access(path.join(root,'build')));
});
