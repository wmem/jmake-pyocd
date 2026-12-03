{% section id="jmake-pyocd:use:reference" title="pyOCD 配置、结果与边界" %}

本插件把芯片支持管理、离线镜像检查和实际设备操作放在同一命令下。先按[README](../../README.md)安装，再根据当前任务查询本页。`--check` 不连接探针；flash、verify、readback、reset 的作用不同。

## Python 环境

在工程配置中声明 `install.pyocd = {}`，`jmake install` 才会准备私有 Python 环境。安装时优先使用已有 uv，否则使用 Python venv/pip，并按随包的 `runtime/requirements.lock` 安装依赖；普通设备命令不安装 Python 包，也不修改系统 Python。

| install.pyocd 字段 | 默认值 | 作用 |
| --- | --- | --- |
| `venv` | `.jmake/pyocd` | 工程内的 Python 环境目录 |
| `cacheDir` | `.jmake/pyocd-cache` | uv 依赖安装缓存目录，不是芯片包目录 |
| `uv` | `uv` | 检测和调用的 uv 可执行文件 |
| `python` | `python3` | 创建环境时选择的 Python 解释器 |

公开 `prepareRuntime(config, ctx)` 提供同一安装动作，返回 `{status:'ready', python, versions}`；通常无需手动调用。这里的安装器配置与顶层设备配置 `pyocd` 是两个对象。

执行操作时，顶层 `pyocd.python` 可显式指定解释器；未指定则优先使用已就绪的 `.jmake/pyocd/bin/python3`，不存在时使用 `python3`。自定义 install.pyocd.venv 后，也应将 pyocd.python 指向该环境中的解释器。帮助和普通 import 不准备环境。

## 命令与芯片包

下列命令均在配置了插件的工程中执行。芯片包按 pyOCD 当前用户管理，不因填写 chip 自动下载。

| 命令 | 用途和前提 |
| --- | --- |
| `jmake pyocd targets` | 列出当前 SDK 和芯片包可用的目标，不要求 chip 或探针 |
| `jmake pyocd pack show` | 显示已安装芯片包及版本 |
| `jmake pyocd pack find <型号>` | 查询匹配的支持包；首次可能联网下载索引 |
| `jmake pyocd pack install <型号>` | 下载并安装匹配的支持包；安装后用 targets 确认目标名 |
| `jmake pyocd probes` | 枚举连接的探针，不要求 chip |
| `jmake flash [名称]` | 烧录命名下载；downloads 只有一项时可省略名称，支持 --check |
| `jmake pyocd flash --check` | 离线解析镜像和检查地址；verify/readback 也支持 --check |
| `jmake pyocd flash` | 编程，默认 halt、sector erase，并实际读回验证 |
| `jmake pyocd verify` | attach 后读取镜像对应段并比较，不编程、不复位、不 halt |
| `jmake pyocd readback` | 读取、保存并比较镜像对应段；同样要求 image 和 memory，不是任意地址 dump |
| `jmake pyocd reset` | 连接指定目标并复位 |

芯片包命令只接受其位置参数和 `--json`；它们使用顶层 `pyocd.python`，不求值 settings。`--json` 返回 `{output, diagnostics}` 文本包装，并沿用 pyOCD 子命令退出码，不把 SDK 的文本输出转换成目标或芯片包对象数组。

## 命名下载与直接 flash

pyocd.downloads 是名称到单镜像配置的映射，完整例子见 [README](../../README.md#按名称选择下载)。名称以 ASCII 字母、数字或下划线开头，后续可含字母、数字、下划线、点和连字符；精确匹配，不支持 Glob。

| 配置和调用 | 选择结果 |
| --- | --- |
| downloads 只有一项，运行 `jmake flash` | 自动选择该项 |
| 多项，运行 `jmake flash product` | 只执行 product |
| 多项且未给名称 | 执行前报错，列出可选名称 |
| 未知名称、额外位置参数或空/非法 downloads | 执行前报错，不启动 worker |
| 原有顶层 image，未声明 downloads | 保持单镜像操作，可使用 `jmake flash` 或原 pyocd flash 命令 |

`jmake pyocd flash/verify/readback [名称]` 共用同一选择规则；`--check` 只做所选镜像的离线检查。不读取未选中项的镜像，也不会自动依次烧录所有项。probes/reset 与 targets/pack 的原有参数合同保持不变。

配置按公共字段 → 命名项 → 生效的 settings(ctx) → CLI 参数覆盖。嵌套 image、memory、pyocd 对象按整项替换，不进行隐式深合并；命名项需要覆盖这些对象时应给出完整值。命名项声明 settings 时替代公共 settings，只求值生效函数一次。CLI 对 image/address 的覆盖仍沿用原有逐字段行为。

普通 API 可调用 `selectDownload(projectConfig, name?)` 取得合并后的 PyOCDConfig，再交给 flash/verify/readback/check。选择函数是同步的，只选择和合并声明，不求值 settings、不读取镜像或连接探针；它与命令使用相同的单项默认和错误规则。

```js
const api = await use('@wmem/jmake-pyocd')
const selected = api.selectDownload(pyocd, 'product')
await api.flash(selected, ctx)
```

此片段中的 pyocd 是工程配置，ctx 是当前 Jmake Context。命名操作的 CLI 结果增加 download 字段，便于核对所选名称；普通操作 API 的结果保持原结构。报告继续使用请求 UUID 隔离，不合并不同下载请求。

新增的 flash 命令由已安装插件提供，不需要工程手写 Task。已有同名 Task/其他插件命令时，Core 会列出冲突来源；应显式移除或改名，不会覆盖用户定义。

## API 和配置

配置类型分为单次操作 PyOCDConfig 和带 downloads 的 PyOCDProjectConfig。公开 `execute(operation, config, context)` 及 `probes/flash/verify/readback/reset/check(config, context)` 返回 Promise。execute 的 operation 为相应名称；芯片包管理通过上述 CLI 提供，没有同名 targets/pack 普通 API。

Jmake 工程中使用 `await use('@wmem/jmake-pyocd')`；普通 Node 程序从包入口导入，可传 `{projectDir, signal}` 或完整 Jmake Context。所有相对镜像和报告路径以工程目录解释。

| 顶层 pyocd 字段 | 类型、默认值和规则 |
| --- | --- |
| `chip` | 目标名字符串；除 probes 和芯片包命令外必填，离线 check 也需要名称但不验证 SDK 支持 |
| `downloads` | 仅工程配置；`Record<string, PyOCDConfig>`，各项一个镜像，选择规则见上文 |
| `image` | 路径字符串或 `{file, format?, address?}`；.bin 默认按 BIN，其余默认 ELF；BIN 必须给 address |
| `memory` | `{start, size}`，镜像操作必填；start 非负，size 正，全部段须处于范围内 |
| `probe` | 可选 ID 子串，按不区分大小写的子串匹配；最终须恰好一个探针 |
| `probeType` | 可选 cmsisdap/jlink |
| `protocol` | swd/jtag，默认 swd |
| `frequency` | 正安全整数 Hz，默认 1000000 |
| `frequencies` | 正整数数组，默认仅 frequency；flash 按显式顺序重试，其它设备操作只用 frequency |
| `verify` | 布尔，默认 true；只控制 flash 后的读回校验，独立 verify 总是校验 |
| `connect` | attach/halt/under-reset/pre-reset；verify/readback 默认且必须 attach，其它操作默认 halt |
| `smartFlash/keepUnwritten` | 可选布尔，原样传入 pyOCD FileProgrammer；擦除策略默认 sector |
| `pyocd` | 额外原生选项；target_override、frequency、dap_protocol 不能与外层配置冲突 |
| `reportDir` | 默认工程内 build/pyocd，不随 Core 自定义 buildRoot 自动改变 |
| `lockNamespace` | 默认 jmake-pyocd；字母数字、下划线和连字符，同探针 ID 与 namespace 的调用互斥 |
| `python` | 操作时的 Python 解释器，选择规则见上文 |
| `settings(ctx)` | 显式操作时求值的异步/同步函数，返回配置覆盖；CLI 参数再覆盖该结果 |

CLI 可覆盖 `--probe/--image/--address/--frequency/--verify`，地址参数覆盖 image.address。普通 API 的 settings 结果也覆盖同名静态字段。ELF 只采用非空 PT_LOAD 的物理地址；空 BIN、越界末字节、截断 ELF 或无加载段在连接前失败。

verify/readback，以及 verify=true 的 flash，必须关闭 `cache.enable_memory` 与 `cache.read_code_from_elf`，默认已为 false；不能以 SDK 缓存读数冒充本次验证。设备操作是主动 Command/API，不放入文件 Rule。

## 返回结果、报告与失败

成功结果是普通对象，包含 `status:'PASS'`、operation 和本次 requestId；Python 原始字段 request_id 也保留。不同操作提供以下内容：

| 操作 | 主要结果 |
| --- | --- |
| probes | `probes:[{id, description}]` |
| check | `segments:[{address,size}]`，不连接探针或要求已安装芯片包 |
| 设备操作 | chip、probe、attempts、report_dir；尝试记录包含 frequency、stage、status，校验时包含 bytes/segments/verified 等字段 |

请求配置暂存于 reportDir/.requests，结束后清理；进入设备阶段后，报告写入 `reportDir/<operation>-<requestId>/`，包括 result.json、pyocd.json 和按段保存的 readback 文件。离线 check 也可能创建请求目录，不能把“不连接设备”理解为“不写任何本地文件”。

失败抛出 `PyOcdError`，通过 operation、code、result、reportDir 查询原因。CLI 将该错误结果写入 JSON 并采用其退出码；SIGINT/SIGTERM 收束 worker、退出 Session 并释放探针锁。取消或响应丢失可能是 CANCELLED/UNKNOWN，不能把旧报告或已发生的物理动作当本次 API 成功。第一个读回不符地址保留在失败诊断中。

worker 在打开 J-Link 前保留自动固件升级保护和供电策略。普通 import/help、离线检查、FakeConnector 和 SDK 接口核对均不代表物理探针验收。

## 验证与支持边界

`npm test` 覆盖 Python 控制流、跨进程锁、Node API、GCC ELF 和本地安装/Command 的离线检查。已有 SDK 核对使用 Python 3.12.3 / pyOCD 0.46.1；真实编程、读回和断线仍为 E BLOCKED，Windows/WSL 后端不属于本版。ELF 解析使用 Python 标准库，支持 ELF32/64、两种字节序及扩展 program-header count，离线检查不需要 elftools。

精确声明为 dist/index.d.ts；修改实现时从[任务路由](../agent/routes.md)定位相应测试。

{% /section %}
