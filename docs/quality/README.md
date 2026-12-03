# 当前文档检查与历史整改记录

## 当前检查

当前用法从本仓 README 和 docs/usage/ 进入，维护任务从 docs/agent/routes.md 定位。已有 edoc 时，在本仓运行：

```sh
edoc validate
edoc
```

这些命令不连接设备或运行产品回归。构建后用已有 Playwright CLI 和 Chromium 检查表格、代码与阅读跳转；参数和返回值仍需对照公开类型、实现与实际示例，不能仅凭链接通过认定内容正确。人类可读性按 `/home/mem/.agent/edoc/` 指南检查。

本目录旧 check.py 和 protected-baseline.json 绑定先前整改的产品/证据基线，不作为当前通用检查；保留原文件，不刷新旧基线冒充新结果。五仓源码齐全时，可在 Core 仓显式运行 `uv run --no-project --no-managed-python python docs/quality/check.py --workspace` 检查当前链接、示例语法和跨仓路由。独立插件的文档构建不要求 Core 源码存在。

## 历史整改记录

以下保留先前整改的版本、数据和验收范围，不能当作当前检查结果。


本批仅修改 README、AGENTS、docs 与文档检查，不改变产品行为或原证据。基线为 `55585a6b09ff00d4270b698da7e7cd669eb2597a`；四包各在独立 `docs/quality` 分支提交，未更新封存发行件。

### 组织核对

- README 统一为定位、快速配置、可执行命令、API/限制、排障、测试；安装来源取已取得 tgz 的真实绝对路径，没有假 Git URL。
- 首次用户从 README 进入任务页；已知维护任务从 AGENTS 直接进入 routes，按 doc→src→准确 tests 定位。
- 需要精确查询的字段留在参考页，流程和条件就近解释；主工程通过稳定 projectId 组合手册，包内跨工程位置用代码路径，避免独立 HTML 出现缺内容的跳转按钮。
- 当前用法与历史明确分开，模型/PTY、编译、UML 和实机证明范围分别保留。

详细技术定义从 README 归入 usage 的按任务页面，README 保留安装、命令、限制和排障入口。未执行设备或完整产品回归；真实设备证据缺口保持 E BLOCKED。

### 本次实际检查

README 从 3,939 字节调整为 2,856 字节。当前检查覆盖 5 个入口/使用/路由页、13 个本仓文档链接、12 个真实源码/测试路径，全部通过。检查同时重新计算 5 个已跟踪产品文件及 10 个原 evidence 文件的路径/内容聚合 SHA256，与整改前一致。`protected-baseline.json` 与 `check-result.json` 保留具体值。

`commands.json` 记录本次实际命令与退出码，所有命令 exit 0。edoc validate 为 valid:true，明确发布 5 个文档文件；outline/build 均成功，实际生成 `docs/preview/index.html`。这份新版 HTML 没有覆盖旧 evidence 或 release HTML；历史 development/IR 不纳入当前手册自动发现，未声称其整套历史锚点已通过 edoc。

本任务没有运行 npm test、产品 build 或 release 全库。文档组织核对与技术事实核对分别进行；链接/构建成功不能单独代表文章质量。
