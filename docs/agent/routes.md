{% section id="jmake-pyocd:agent:routes" title="维护任务路由" %}

# pyOCD 任务路由

先把离线镜像检查与真实探针操作分清。普通 import/help 和 `--check` 不连接探针；下面测试的 FakeConnector 只证明控制流。

| 任务 | 文档 | 源码 | 准确测试 |
| --- | --- | --- | --- |
| ESM API、downloads/直接 flash、配置覆盖、请求身份 | [配置与结果](../usage/reference.md) | `dist/index.js`（本包公开入口为直接 JS，非待手改生成物） | `tests/api.test.mjs`、`tests/downloads.test.mjs` |
| 芯片支持查询、芯片包显示/查找/安装 | [命令与芯片包](../usage/reference.md#命令与芯片包) | `dist/index.js` 的 runPackCommand | `tests/api.test.mjs` |
| ELF/BIN 段和范围检查 | [README](../../README.md)、[参考](../usage/reference.md) | `runtime/worker.py` | `tests/test_worker.py` 的 elf/bin boundary 用例、`tests/api.test.mjs` 的 PY1 |
| flash 重试、独立 verify/readback、缓存 | [参考](../usage/reference.md) | `runtime/worker.py` | `tests/test_worker.py` 的 flash/verify/readback 测试 |
| 探针选择、锁、取消、J-Link 保护 | [参考](../usage/reference.md) | `runtime/worker.py` | `tests/test_worker.py` 的 probe/lock/cancel/jlink 测试 |
| 项目私有 Python 环境 | [README](../../README.md) | `dist/index.js` 的 prepareRuntime、`runtime/requirements.lock` | `tests/api.test.mjs` 的 install.modules/Command 测试 |

定点离线验证可用 `node --test tests/api.test.mjs`；worker 状态机为 `python3 -m unittest discover -s tests -v`。它们不会证明实机通过。文档检查用 `edoc validate`、`edoc`；不要为文档任务运行安装 pyOCD 或设备命令。

完整工作区的 Core 当前参考为 `../jmake/docs/reference/core.md`，公开类型源码为 `../jmake/src/core/types.ts`；路径相对本插件仓根；Core与本插件各自生成独立预览。独立包不要求父工程目录存在。

当前文档的检查方式及历史基线说明见[文档检查](../quality/README.md)；旧基线脚本不作为当前通用验证。

{% /section %}
