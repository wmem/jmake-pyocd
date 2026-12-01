# Python 后端来源与变更

以只读 x-pyocd 4ce9fc1 的 MIT worker/test 为基础，保留探针选择、J-Link 保护、频率尝试、sector 编程、实读与合作锁。原20个测试名称保留；ELF 测试从 elftools 替身改为真实 ELF32/64/大小端/扩展计数字节，边界语义保持。新增独立verify、首个不符地址、缓存前置拒绝、取消关闭/报告；统一经 Jmake Command/API 接入。新接口无需旧 Xmake/Lua/配置兼容，旧仓未修改。
