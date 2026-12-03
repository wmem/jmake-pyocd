export interface PyOCDConfig {
 chip?:string;image?:string|{file:string;format?:'elf'|'bin';address?:number};memory?:{start:number;size:number};
 probe?:string;probeType?:'cmsisdap'|'jlink';frequency?:number;frequencies?:number[];protocol?:'swd'|'jtag';
 connect?:'attach'|'halt'|'under-reset'|'pre-reset';verify?:boolean;smartFlash?:boolean;keepUnwritten?:boolean;
 pyocd?:Record<string,unknown>;reportDir?:string;python?:string;lockNamespace?:string;
 settings?:(context:ExecutionContext)=>Partial<PyOCDConfig>|Promise<Partial<PyOCDConfig>>;
}
export interface PyOCDProjectConfig extends PyOCDConfig {downloads?:Record<string,PyOCDConfig>}
/** 只选择配置；不执行 settings 或设备操作。无名称且只有一项时自动选择。 */
export function selectDownload(config:PyOCDProjectConfig,name?:string):PyOCDConfig;
export interface ExecutionContext {paths?:{projectDir:string};projectDir?:string;signal?:AbortSignal;log?:(message:string)=>void;withProjectLock?<T>(fn:()=>T|Promise<T>):Promise<T>;exec?:(program:string,args:string[],options?:{cwd?:string;env?:Record<string,string>;stdio?:'inherit'|'pipe';signal?:AbortSignal})=>Promise<{code:number;stdout:string;stderr:string}>}
export interface OperationResult {status?:'PASS'|'FAIL';operation:string;attempts?:Record<string,unknown>[];segments?:Array<{address:number;size:number}>;probes?:Array<{id:string;description:string}>;[key:string]:unknown}
export function execute(operation:'probes'|'flash'|'verify'|'readback'|'reset'|'check',config?:PyOCDConfig,context?:ExecutionContext):Promise<OperationResult>;
export function probes(config?:PyOCDConfig,context?:ExecutionContext):Promise<OperationResult>;
export function flash(config:PyOCDConfig,context?:ExecutionContext):Promise<OperationResult>;
export function verify(config:PyOCDConfig,context?:ExecutionContext):Promise<OperationResult>;
export function readback(config:PyOCDConfig,context?:ExecutionContext):Promise<OperationResult>;
export function reset(config:PyOCDConfig,context?:ExecutionContext):Promise<OperationResult>;
export function check(config:PyOCDConfig,context?:ExecutionContext):Promise<OperationResult>;
export const commands:Record<string,unknown>;

export function prepareRuntime(config:{venv?:string;cacheDir?:string;uv?:string;python?:string},context:ExecutionContext):Promise<{status:string;python:string;versions:string[]}>;
export const installers:Record<string,typeof prepareRuntime>;

export class PyOcdError extends Error {constructor(operation:string,result:Record<string,any>,code?:number,cause?:unknown);operation:string;result:Record<string,any>;code:number;reportDir?:string}
