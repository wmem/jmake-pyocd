# jmake-pyocd

Linux 的 Jmake pyOCD 插件，提供芯片支持查询、芯片包安装、离线镜像检查，以及 probes、flash、独立 verify、readback 和 reset。需要 Node.js 24 和 Python 3.11+，设备操作还需要相应探针、权限和目标支持。

| 想做什么 | 入口 | 详细说明 |
| --- | --- | --- |
| 准备私有 Python 环境 | `install.pyocd`、`jmake install` | [安装器参数](docs/usage/reference.md#python-环境) |
| 确认芯片支持或补装芯片包 | `targets`、`pack show/find/install` | [命令与芯片包](docs/usage/reference.md#命令与芯片包) |
| 不连接设备地检查镜像 | `flash/verify/readback --check` 或 `check()` | [操作与配置](docs/usage/reference.md#api-和配置) |
| 选择探针、烧录、校验、读回或复位 | `flash [名称]`、`pyocd probes/flash/verify/readback/reset` | [配置、结果与边界](docs/usage/reference.md) |

## 安装插件

在 Linux 工程中准备 Node.js 24+、[Jmake CLI](https://github.com/wmem/jmake#readme) 和 Python 3.11+（可用 `uv` 或 `venv/pip`），在 `jmake.js` 中声明：

```js
export const install = {
  modules: {'@wmem/jmake-pyocd': '0.2.0'},
  pyocd: {} // 执行 jmake install 时自动安装 pyOCD SDK
}
```

在工程根目录运行 `jmake install`，插件会准备项目专用的 pyOCD 环境。也可将版本值换成 Git 来源 `git+ssh://git@github.com/wmem/jmake-pyocd.git` 或本地 tgz 的绝对路径。

## 确认芯片支持并安装芯片包

1. 运行 `jmake pyocd targets` 查看当前可用目标。找到你的芯片时，直接将列表中的目标名填入 `pyocd.chip`。
2. 如果列表中没有你的芯片，按实际型号查找厂商的芯片支持包（DFP）。例如 `jmake pyocd pack find stm32l073`。首次查找可能联网下载索引。
3. 确认匹配的厂商和型号后，运行 `jmake pyocd pack install stm32l073` 下载并安装对应芯片包。
4. 再次运行 `jmake pyocd targets`，确认目标名已出现。`jmake pyocd pack show` 可查看已安装的包及其版本。

这些命令可以在连接探针或配置芯片之前执行。pyOCD 按当前用户管理芯片包；仅在 `jmake.js` 填写芯片型号不会触发下载。[pyOCD 目标支持文档](https://pyocd.io/docs/target_support.html)

## 检查镜像与操作设备

在同一个 `jmake.js` 中配置实际目标、镜像和地址范围：

```js
export const pyocd = {
  chip: 'your-pyocd-target',
  image: {file: 'build/app.bin', format: 'bin', address: 0x08000000},
  memory: {start: 0x08000000, size: 0x100000},
  frequency: 1000000,
  verify: true
}
```

`jmake pyocd flash --check --json` 离线检查镜像和地址，无需芯片包。设备操作包括 `probes`、`flash`、`verify`、`readback` 和 `reset`，运行 `jmake pyocd --help` 可查看命令选项。

## 按名称选择下载

需要保留 product、app 等多套下载时，将每个镜像放在 pyocd.downloads 中；公共 chip、memory、探针和频率由各项继承：

```js
export const pyocd = {
  chip: 'your-pyocd-target',
  memory: {start: 0x08000000, size: 0x100000},
  downloads: {
    product: {image: {file: 'build/product.bin', address: 0x08000000}},
    app: {image: {file: 'build/app.bin', address: 0x08010000}}
  }
}
```

```sh
jmake flash product --check
jmake flash product
jmake flash app
```

只有一项下载时可以直接 `jmake flash`；多项时必须指定名称，未知名称会列出可选项，每次只执行一项。`jmake pyocd flash/verify/readback [名称]` 使用相同规则，原有单镜像配置仍可使用。安装插件后自动提供 flash 命令，工程中已有同名 Task 时须移除或改名，Core 会明确报冲突。

参数覆盖、settings 和普通 API 选择见[命名下载参考](docs/usage/reference.md#命名下载与直接-flash)。

## API 与限制

`await use('@wmem/jmake-pyocd')` 返回 `selectDownload/execute/probes/flash/verify/readback/reset/check`；例如 `await api.verify(config,ctx)`。verify/readback 必须 attach，不 halt、复位或编程；flash 默认 halt 且实际读回验证，`verify:false` 才显式关闭。地址段、探针选择、重试频率、缓存和取消结果详见[配置参考](docs/usage/reference.md)。

本包首版限 Linux。FakeConnector/状态机、离线镜像检查和真实 SDK 接口核对不代表物理探针通过；真实编程/读回/断线验收仍 **E BLOCKED**。设备操作是主动 Command/API，不放入文件 Rule。

## 排障

`--check` 失败先核对 image 的真实格式、BIN 地址和 memory 全段范围。多个探针匹配时显式给 probe ID；独立 verify 失败应查看报告的第一个不符地址，不以历史报告或缓存读数代替本次验证。worker 中断可能给出 CANCELLED/UNKNOWN，不能冒充本次成功。详见[状态与结果](docs/usage/reference.md)。

## 测试与文档

[任务路由](docs/agent/routes.md)按离线检查、worker、安装/API 定位源码和定点测试；完整开发命令为 `npm test`。当前既有证据在 `evidence/`，新版文档检查在 `docs/quality/`，离线手册在 `docs/preview/index.html`。MIT 授权见 `LICENSE`。

维护任务从[任务路线](docs/agent/routes.md)进入；仓库约定和使用文档均归入 docs/。

与 Core 的集成测试在本仓运行 `npm run test:core-integration`，可用 `JMAKE_ROOT` 指定 Core 源码目录，默认使用相邻的 `jmake` 仓。
