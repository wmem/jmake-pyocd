# jmake-pyocd

Linux 的 Jmake pyOCD 插件，提供 probes、flash、独立 verify、readback 和 reset。普通导入和帮助不连接设备；`--check` 只解析镜像和地址范围，不导入 pyOCD 或打开探针。需要 Node.js 24、Python 3；实际设备操作还需明确准备目标与探针。

## 快速配置

先取得本包 tgz 并安装 Jmake。本工作区来源如下；其它机器请改成已取得文件的绝对路径。

```sh
export JMAKE_PYOCD_TGZ="$(realpath ../jmake-core/.cache/clean-release/jmake-pyocd-0.1.0-dev.1.tgz)"
test -f "$JMAKE_PYOCD_TGZ"
```

在 `jmake.js` 声明来源及真实目标参数。`image.file`、chip、memory 必须替换成产品事实；BIN 的 address 不能省略。

```js
export const install = {
  modules: {'jmake-pyocd': process.env.JMAKE_PYOCD_TGZ}
}
export const pyocd = {
  chip: 'your-pyocd-target',
  image: {file: 'build/app.bin', format: 'bin', address: 0x08000000},
  memory: {start: 0x08000000, size: 0x100000},
  frequency: 1000000,
  verify: true
}
export default () => {}
```

## 执行命令

以下只安装 JS 模块并做离线检查，不连接板卡：

```sh
jmake install
jmake pyocd --help
jmake pyocd flash --check --json
```

实际设备命令为 `jmake pyocd probes|flash|verify|readback|reset`。要准备项目私有 Python 环境，在 install 域显式增加 `pyocd:{}`，再执行 install；它用已有 uv 或 Python venv/pip 和随包 requirements.lock，不改系统 Python。普通命令不安装 Python 包。

## API 与限制

`await use('jmake-pyocd')` 返回 `execute/probes/flash/verify/readback/reset/check`；例如 `await api.verify(config,ctx)`。verify/readback 必须 attach，不 halt、复位或编程；flash 默认 halt 且实际读回验证，`verify:false` 才显式关闭。地址段、探针选择、重试频率、缓存和取消结果详见[配置参考](docs/usage/reference.md)。

本包首版限 Linux。FakeConnector/状态机、离线镜像检查和真实 SDK 接口核对不代表物理探针通过；真实编程/读回/断线验收仍 **E BLOCKED**。设备操作是主动 Command/API，不放入文件 Rule。

## 排障

`--check` 失败先核对 image 的真实格式、BIN 地址和 memory 全段范围。多个探针匹配时显式给 probe ID；独立 verify 失败应查看报告的第一个不符地址，不以历史报告或缓存读数代替本次验证。worker 中断可能给出 CANCELLED/UNKNOWN，不能冒充本次成功。详见[状态与结果](docs/usage/reference.md)。

## 测试与文档

[任务路由](docs/agent/routes.md)按离线检查、worker、安装/API 定位源码和定点测试；完整开发命令为 `npm test`。当前既有证据在 `evidence/`，新版文档检查在 `docs/quality/`，离线手册在 `docs/preview/index.html`。MIT 授权见 `LICENSE`。

维护任务从[任务路线](docs/agent/routes.md)进入；仓库约定和使用文档均归入 docs/。
