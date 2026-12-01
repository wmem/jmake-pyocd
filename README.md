# jmake-pyocd

Linux 的 Jmake pyOCD 插件，提供探针枚举、flash、独立 verify、readback 与 reset。普通导入、install 和帮助都不连接设备。`--check` 只解析镜像和地址范围，不导入 pyOCD 或连接探针。

在 jmake.js 中声明实际包来源和目标配置：

```js
export const install = {
    modules: {'jmake-pyocd': '../packages/jmake-pyocd'},
    pyocd: {} // 显式准备本工程 .jmake/pyocd 虚拟环境
}
export const pyocd = {
    chip: 'your-pyocd-target',
    probe: 'your-probe-id',
    image: {file: 'build/app.bin', format: 'bin', address: 0x08000000},
    memory: {start: 0x08000000, size: 0x100000},
    frequency: 1000000,
    verify: true
}
```

然后执行 `jmake install`、`jmake pyocd flash --check --json`。实际设备操作分别使用 `jmake pyocd probes|flash|verify|readback|reset`。install.pyocd 显式使用已有 uv 或 Python venv/pip 按随包 requirements.lock 准备项目环境；不修改系统 Python。普通命令不安装 Python 包，默认优先已准备的本工程环境，否则使用 python3；也可用 python 显式指定解释器。

## API 和配置

`await use('jmake-pyocd')` 返回 execute、probes、flash、verify、readback、reset、check。调用例如 `await api.verify(config, ctx)`；普通 Node 调用可以提供 `{projectDir, signal}`，或完整 Jmake Context。执行结果来自本次 Python worker，不读取历史报告冒充成功。失败抛出 PyOcdError，result 包含本次 request_id、阶段、attempts、段范围、探针及报告路径（已进入设备阶段时）；取消或响应丢失单列 CANCELLED/UNKNOWN，不能把报告中的物理状态冒充本次 API 成功。

| 字段 | 行为 |
| --- | --- |
| chip | 实际 pyOCD target 名称，probes 之外必填 |
| image | ELF 路径或 {file, format, address}；BIN 必须给地址，ELF 只采用非空 PT_LOAD 的物理地址 |
| memory | 允许的 start/size；整个段、末字节、空 BIN、截断 ELF、无加载段均在连接前检查 |
| probe / probeType | 单探针可省略 ID；零/多匹配报错；类型可为 cmsisdap/jlink |
| frequency / frequencies | 默认 1MHz；flash 可按显式列表重试，其它操作只用 frequency |
| verify | flash 默认实际读回验证；false 显式省略，独立 verify 总是读回 |
| connect | flash 默认 halt；verify/readback 默认且必须 attach，不复位、不 halt、不编程 |
| smartFlash / keepUnwritten | 布尔参数原样进入 pyOCD FileProgrammer，默认 sector erase |
| pyocd | 额外原生选项；target/frequency/protocol 冲突明确报错，实际验证必须关闭内存和 ELF 代码读取缓存 |
| reportDir / lockNamespace | 默认 build/pyocd 与 jmake-pyocd；使用同探针 ID 和 namespace 的调用互斥 |
| settings(ctx) | 显式运行时才求值；CLI 指定值优先于返回配置 |

CLI 可覆盖 probe、image、address、frequency 和 verify。Python worker 保留 J-Link 自动固件升级保护及供电策略，记录每次频率尝试、实读数据与第一个不符地址。SIGINT/SIGTERM 收束子进程、退出 Session 并释放探针锁。设备操作是主动 Command/API，不放入普通文件 Rule。

## 验证与边界

`npm test` 运行移植并扩展的真实 Python 控制流/跨进程锁用例，以及 Node API、实际 GCC ELF 和正式 Jmake 本地安装/Command 的离线检查。FakeConnector 只证明状态机，不代表物理探针或板卡通过。

本轮已在 work/.cache 隔离环境准备 Python 3.12.3 / pyOCD 0.46.1 并核对真实 SDK 接口；没有真实探针和设备操作授权，PY4 实机为 BLOCKED；源码、离线校验和模拟验证可以独立复跑。Windows/WSL 后端不属于本版。原 Python worker 的 MIT 版权保留在 LICENSE；ELF 边界检查改用 Python 标准库支持 ELF32/64、两种字节序及扩展 program-header count，不需要为离线检查安装 elftools。
