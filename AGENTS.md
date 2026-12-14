# Windows 测试

- 测试默认在后台无窗口运行，避免弹出终端、黑框或抢占焦点。通过 PowerShell 7 的 `scripts/run-hidden.ps1` 启动测试命令，浏览器使用 headless 模式。除非用户明确要求，勿启动会显示桌面窗口的交互测试。
- 新增子进程时，Python 使用 `store.run_process` 或 `CREATE_NO_WINDOW`，Node 使用 `windowsHide: true`。仅重定向输出不能保证隐藏控制台。

# 插件接口维护

- `docs/sources/python-plugin-protocol.json` 是插件契约的可编辑来源，`docs/python-plugin-protocol.html` 是对应的离线说明。新增插件或扩展能力时，同步维护这份文档，使用 `docs/development.md` 指定的 rtd-html-docs 渲染器重建并验证。
- 保持 Worker 与控制器独立于模型框架。跨插件通用需求通过有明确语义和版本的可选接口扩展；模型专属参数、预处理与权重约定保留在插件配置中。
- 基础生命周期为 `load`、`predict`、`close`。可选接口必须说明调用阶段、输入输出、失败行为与缺失时的回退。新插件不应伪造另一框架的对象来迎合内部实现。
- 应用共用的清单扩展放在 `extensions.modeldock`；插件专属扩展使用插件 ID 作为命名空间。不得默默改变现有字段含义或把插件专属参数名写死在通用界面中。
- 接口扩展需更新 SDK 版本、声明的兼容范围及所用锁文件，并保留旧插件的兼容验证。破坏性变化必须说明迁移路径；不要为新插件改变既有模型的解码约定。
- 新插件需验证真实生命周期、错误权重、结果契约及适用的本机/SSH 路径。合成权重只验证结构和流程，不宣称业务精度。发布前完成 Windows 原生检查及签名升级验证。
