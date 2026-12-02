{% section id="jmake-pyocd:use:index" title="使用 jmake-pyocd" %}

先按[README](../../README.md)安装插件，用 `jmake pyocd targets` 确认芯片支持。缺少目标时，用 `pack find` 查找并用 `pack install` 安装对应的芯片包。离线镜像检查可运行 `jmake pyocd flash --check`。连接板卡前再查[配置与结果](reference.md)，确认 chip、probe、地址范围、attach/halt、缓存与实际验证规则。

文档和离线检查不会授权设备操作。当前真实设备验收为 E BLOCKED；源码任务见 `docs/agent/routes.md`。

{% /section %}
