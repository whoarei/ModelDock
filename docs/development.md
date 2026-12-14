# ModelDock 使用、开发与维护

本文保留使用约定、开发、验证、发布和文档维护说明。下列命令默认从仓库根目录执行，另有说明的除外。

当前参考插件使用 batch=1 和 NCHW float32 输入。Windows 的 ONNX 插件支持 CPU 和 DirectML，Linux 与 timm 使用 CPU。检测 mAP 和纯推理张量基准尚未开放。分类概率和检测置信度均不代表准确率。

参考分类插件采用 RGB、中心裁剪、ImageNet 均值/方差，B0 为 224×224，B1 为 240×240，输出为 logits。不同预处理约定请创建自己的插件。

## 批量图片与视频

在“图片”中选择一个或多个文件，也可以选择图片目录。使用 SSH 节点时，可直接填写远端文件或目录路径，每行一个。工作台展开目录并去重后，只有一张图片时运行单图测试，多张时运行批量测试。移除输入后会重新判断。需要预热和重复推理时，选择“性能”。

批量测试的图片列表随滚动位置加载，Ctrl 加滚轮调整缩略图大小。方向键切换已选图片，定位按钮返回选中项。点击未推理的缩略图会提交单图任务，单独保留测试记录。调整模型和参数会清除当前预览选择。

在“视频”中导入单个 MP4、MOV、AVI、MKV、WebM 或 M4V 文件。读取视频的机器需要在 PATH 中提供 ffmpeg 和 ffprobe。SSH 节点需先重新部署控制器。使用本机源时本机先建立索引，首次推理上传原视频到节点的摘要缓存。使用节点已有路径可以省去上传。开发用浏览器通过上传桥保存输入副本，单文件上限 2 GiB。桌面端直接引用原文件。

默认每秒 1 帧，可按间隔、均匀数量或全部帧采样。开始时间包含在内，结束时间不包含在内，以秒计。单次最多选择 250000 帧。索引按首个视频流的数据包显示时间排序，要求每帧对应一个有效且唯一的显示时间。跳转框接受秒或分秒，定位到指定时间及之后的首个采样帧，超过最后采样点时定位到末帧。批量运行期间点击未完成帧会跟随该任务进度。

视频索引位于数据目录的 video-index。缩略图缓存在 video-thumbs.sqlite，按最近访问顺序淘汰，图片内容预算为每节点 512 MiB。SQLite 可以复用已释放的页，数据库文件还包含索引等开销。前端按 128 MiB、最多 400 项缓存缩略图。任务使用单个临时 PNG，不保存逐帧高清预览。请保留原视频以便历史预览。报告中的抽帧时间与图片处理耗时分开记录，吞吐量计入抽帧，只统计实际执行的成功帧。

## YOLO 目标检测

更新内置 YOLO 插件至 0.2.0，重新准备环境。选择 ONNX 权重后，导入窗口自动识别格式、输入尺寸和类别。SSH 上传本机文件需要点击“上传到当前节点并识别”。原有 YOLOv8n/s 实例重新验证后仍按原 640×640 配置运行。

- **通用检测**接收 `[1, 4+C, N]`，按中心点、宽高和类别概率解码，由插件按类别执行 NMS。
- **端到端检测**接收 `[1, N, 6]`，每行依次是两个角点、置信度和类别 ID。适用于该布局的无 NMS 检测头和内置 NMS 的模型，不再重复去重。

仅接受单输入、单输出 float32 检测图，输入为 RGB NCHW，坐标以输入像素表示。支持非方形固定尺寸，动态高宽需要有效的 `imgsz`。插件读取 `names` 和 `nc`，手动提供的类别文件优先。端到端输出缺少类别元数据时无法推断类别总数，未提供映射时显示类别编号。形状相同仍需核实语义，NHWC、分割、姿态、旋转框和独立目标分数不在支持范围内。

## 运行方案、升级与评估

ResNet 分类支持 18、34、50、101、152 的 ONNX 导出，具体输入输出见 [插件说明](../plugins/resnet/README.md)。在插件管理选择 onnx-directml 使用默认 DirectML 设备，加载时要求 DmlExecutionProvider 并关闭算子 CPU 回退。执行策略遵循 [ONNX Runtime DirectML 文档](https://onnxruntime.ai/docs/execution-providers/DirectML-ExecutionProvider.html)。环境准备成功仅代表依赖已就绪，模型兼容性由加载与实际运行验证。在具有 DirectML 适配器的 Windows 上设置环境变量 MODELDOCK_TEST_DIRECTML=1 运行硬件测试。

0.4.0 起使用新的 Tauri 更新公钥，标识为 `A394CF4880E9C1FD`。0.3.0 及以前的版本只信任原公钥，须从 GitHub Releases 手动下载安装 0.4.0。先结束本机任务并退出应用，无需删除用户目录。升级测试使用内嵌新公钥的测试客户端，验证新密钥下的后续更新通道。

升级后可在插件管理更新内置插件、准备环境并重新验证模型。旧模型和历史任务保留。SSH 节点先重新检查并部署控制器。旧版 SDK 的校验和模型适配器继续在原环境运行，控制器为 0.1.0 和 0.1.1 提供兼容的任务执行循环。

批量分类可在工作台选择本机 UTF-8 CSV 作为标注。首行为 filename,class_id，其余每行一个基名和从零开始的类别编号。要求模型有类别文件，输入基名唯一，标注无重复、无遗漏和额外行。提交时固定映射，重测沿用该映射。命中率只计算成功样本，报告给出排除数及映射摘要。标注文件与图像名称需要匹配，使用 SSH 时 CSV 会上传至执行节点。

## 应用在线更新

0.2.0 起，桌面安装版会在启动后检查新的稳定版，也可以从侧栏“应用更新”手动检查。查看更新说明后点击“下载并安装”，应用校验内容签名和版本后安装并重启。本机任务、权重下载或插件环境操作尚未完成时会阻止安装；网络与校验失败可重试。

更新保留用户目录中的模型、插件环境与测试记录。浏览器开发预览不提供安装更新；旧版用户请按上面的密钥迁移说明手动升级到 0.4.0。首次正式安装包见 [v0.2.0](https://github.com/whoarei/ModelDock/releases/tag/v0.2.0)。

## 从 URL 导入权重

在“模型管理 → 导入模型”选择插件和支持模型，将“权重来源”切换为“URL 下载”，粘贴 HTTP/HTTPS 文件直链后点击“下载权重”。可选填写保存文件名和发布方提供的 SHA-256；下载完成后配置类别文件与参数，点击“验证并导入”。下载成功不等于模型兼容，仍由插件完成加载检查。

选中本机时下载到本机缓存；选中 SSH 节点时由该节点直接下载，类别文件填写远端路径。单文件最大 2 GiB，当前节点最多同时下载 3 个文件；支持重定向、取消和失败重试，重试从头开始。关闭导入窗口会请求取消正在进行的下载，成功文件保留在内容缓存中。链接返回登录页或分享网页时会提示改用文件直链；首批插件仍只支持声明的 ONNX 格式。

URL 权重下载从 0.3.0 起提供。

## timm 图像分类

在插件管理准备“timm 图像分类”的 torch-cpu 环境，再导入模型。timm 使用 SDK 0.1.2 的可选 describe/1 元数据接口；目录固定于 timm 1.0.31，包含 209 个常见 ImageNet-1k 配置，可搜索模型名并按家族筛选。选择“官方预训练权重”下载后自动填入 ImageNet 类别；也可导入匹配架构的 safetensors 或 PT/PTH/BIN 张量权重，填写训练时的类别数与类别文件。加载严格检查权重键、形状与类别数。

本版仅 CPU、batch=1，自动采用所选配置的输入尺寸、裁剪和归一化参数；训练时更改预处理的权重需提供匹配插件配置。安装包不捆绑预训练权重，下载前显示权重许可。目录配置逐次执行加载检查，目录数量不代表逐项业务精度与性能验收。详见 [插件说明](../plugins/timm/README.md)。

## 本地开发

需要 uv 0.13.6、Node.js 22+。Windows 原生开发还需要 Rust stable、Visual Studio C++ Build Tools 和 WebView2。发行安装包携带 uv 和控制器，首次准备 Python/依赖需要联网，之后就绪的本机环境可离线测试；不包含业务模型权重。

```sh
uv sync --locked
npm ci --prefix apps/desktop
uv run python scripts/prepare_resources.py --rust-licenses
```

开发原生桌面窗口：

```sh
cd apps/desktop
npm run tauri -- dev
```

也可以用两个终端运行开发预览（HTTP 桥仅监听 127.0.0.1，发行程序通过 Tauri IPC/stdio 调用控制器）：

```sh
uv run python -m modeldock.cli serve
```

```sh
npm run dev --prefix apps/desktop
```

修改 SDK 后，重新构建随插件分发的 wheel 并刷新它的锁定摘要，再生成资源。uv 工具从官方固定版本下载，并校验仓库中记录的 SHA-256；发行资源包括第三方许可。

```sh
uv run python scripts/prepare_plugins.py --lock
uv run python scripts/prepare_resources.py --rust-licenses
```

## 测试与 Windows 构建

Windows 上用 PowerShell 7 的后台入口运行测试，例如 `./scripts/run-hidden.ps1 uv run --locked pytest`。在 `apps/desktop` 中用 `../../scripts/run-hidden.ps1 node node_modules/@playwright/test/cli.js test` 运行无头浏览器测试。调用程序直接传递参数，结束后返回日志和退出码。原生桌面及升级交互测试会启动应用窗口，应在专用测试桌面运行。

```sh
uv run ruff check packages plugins scripts tests
uv run pytest
npm run build --prefix apps/desktop
```

界面端到端检查使用真实的本机开发桥、uv 环境和 ONNX Runtime。开发机安装 Playwright Chromium 后，在 `apps/desktop` 执行 `npx playwright test`；也可用 `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` 指定已有 Chromium。

`Verify ModelDock` 工作流分别验证 Linux 后端/SSH/浏览器和 Windows 后端/原生构建。Windows 流程构建 NSIS 安装器，并启动 Tauri/WebView2，通过真实 IPC 检查环境、分类、检测、预览和文件导出。成功后可从 Actions 下载 `ModelDock-windows-x64` 产物。稳定版安装包见 [Releases](https://github.com/whoarei/ModelDock/releases/latest)。

`tests` 与 `scripts/create_fixtures.py` 使用微型 ONNX 测试图（颜色分类和固定检测张量）验证协议、NMS、坐标和任务行为，**不是预训练 EfficientNet/YOLO 权重，也不能用其结果宣称业务精度或模型性能**。仓库不捆绑预训练模型或第三方业务图片。

## SSH 节点要求

本机需要 OpenSSH 的 ssh、sftp、ssh-keyscan；远端需要 Linux x86_64、Python 3.11+、可写用户目录和后台进程存活能力。应用核对主机指纹后部署控制器，用 uv 准备插件 Python。使用密钥文件或 SSH agent；加密私钥请先加载到系统 agent，首版不保存口令。

用户在界面点击“检查并部署”后才写入远端工作目录。移除节点只删除连接配置，不删除远端数据。每次任务与传输都有明确节点归属；上传使用 SFTP、摘要校验和原子重命名。

## 发布维护

应用版本由桌面 package.json、Tauri 配置、Cargo.toml 与控制器版本共同维护。SDK（当前 0.1.4）和参考插件采用各自的兼容版本，不随应用版本一起升级。

推送 `v<应用版本>` 标签会先运行完整验证并构建 NSIS 包。配置仓库 Actions Secrets `TAURI_SIGNING_PRIVATE_KEY` 和 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` 后，构建器创建签名草稿，升级验证通过后才会发布稳定版。没有签名 Secret 时仅生成草稿 Release，不能将未签名包发布为在线更新。

本地签名发布时，下载草稿安装包到 `<release-dir>`，使用与目标版本内置更新公钥匹配的私钥：

```sh
cd apps/desktop
npm run tauri -- signer sign --private-key-path <private-key-file> --app-version 0.7.0 <installer.exe>
cd ../..
uv run python scripts/release_assets.py <release-dir> --record
```

将生成的 `release-signatures/v<版本>.json` 提交到 main，会触发 `Verify and publish locally signed release`。该文件只含公开签名、版本与安装包 SHA-256；流水线先检查草稿安装包摘要，再附加更新清单，并复用升级工作流测试下载、安装、重启和数据保留，通过后才发布为 latest。签名记录也可指定已通过验证的源构建，由流水线核对源码、安装包摘要后创建候选标签和草稿，无需重复构建。也可单独运行 `Verify signed application upgrade` 检查指定草稿标签。私钥必须独立安全备份，遗失后无法用现有安装版信任的公钥继续更新。仓库源码只保存公钥，自动签名从 GitHub Actions Secrets 读取私钥。

## 代码布局

```text
apps/desktop/                 React / TypeScript / Tauri
packages/controller/          stdlib 控制器、SQLite、uv、SSH、任务监督
packages/python-sdk/          插件接口、校验、计时、ONNX 适配及 Worker
plugins/efficientnet/          分类参考插件、SDK wheel 与锁文件
plugins/yolo/                  检测参考插件、SDK wheel 与锁文件
plugins/resnet/                ONNX ResNet 分类与 DirectML 运行方案
plugins/timm/                  PyTorch CPU 分类、预训练目录与锁文件
scripts/                      可重建资源和小型 ONNX 测试图
```

Rust 负责桌面系统能力和受控进程桥；本机和远端复用 Python 控制器，避免维护两套任务逻辑。安装目录只含程序资源，环境、权重缓存和任务保存在用户数据目录；可用 `MODELDOCK_DATA_DIR` 指定开发/测试数据目录。

## 方案文档

| 文档 | 内容 | 可编辑源数据 |
| --- | --- | --- |
| [产品方案](product-plan.html) | 定位、对象关系、范围、界面、流程、指标与验收 | [product-plan.json](sources/product-plan.json) |
| [技术方案](technical-plan.html) | 系统架构、uv、SSH、任务状态、计时和验证计划 | [technical-plan.json](sources/technical-plan.json) |
| [Python 插件协议](python-plugin-protocol.html) | 插件清单、支持模型、Python API、分类/检测结果、可视化与兼容规则 | [python-plugin-protocol.json](sources/python-plugin-protocol.json) |

下载仓库后，用浏览器直接打开各 HTML 文件即可离线阅读。GitHub 文件页展示的是 HTML 源码；请下载文件或克隆仓库后打开。文档包含左侧目录、默认橙色的 10 套配色切换与“打印 / 保存 PDF”入口，无 CDN 或远程字体依赖。

插件接口以 [Python 插件协议](python-plugin-protocol.html) 为持续维护的契约来源；新增或扩展接口时，同步维护源数据、兼容说明与测试。维护规则见 [AGENTS.md](../AGENTS.md)。

## 已确定的设计原则

- 插件是部署与环境维护单元；每节点、每插件一个启用中的 uv 环境。
- 插件声明支持的模型列表，用户导入权重与类别形成模型实例。
- 统一分类与检测结果协议，模型开发者主要实现 Python 适配器。
- 本机与 SSH 远程执行复用同一任务协议，任务状态与连接状态分别管理。
- 首批参考方向为 EfficientNet 分类与 YOLO 检测，兼容范围以实现阶段验证为准。

## 文档维护

风格及渲染工具来自用户指定的 [whoarei/skills](https://github.com/whoarei/skills) 中的 [rtd-html-docs](https://github.com/whoarei/skills/tree/f8d312ed5e5f091e80562cf463758787e176d208/rtd-html-docs)；本次固定提交为 `f8d312ed5e5f091e80562cf463758787e176d208`。该源仓库需要相应访问权限，工具不复制进本仓库。

编辑 `docs/sources/*.json` 后，使用该 skill 的渲染器重建（`<skill-dir>` 为其 `rtd-html-docs` 目录）：

```sh
node <skill-dir>/scripts/render.mjs --input docs/sources/product-plan.json --output docs/product-plan.html --force
node <skill-dir>/scripts/render.mjs --input docs/sources/technical-plan.json --output docs/technical-plan.html --force
node <skill-dir>/scripts/render.mjs --input docs/sources/python-plugin-protocol.json --output docs/python-plugin-protocol.html --force
```

验证使用相同 skill 的 `scripts/verify.mjs`，需要 Node.js、Playwright 和 Chromium。将截图、报告与验证 PDF 输出到仓库外的临时目录；浏览器模块和可执行文件路径按本机安装情况传入。

```sh
node <skill-dir>/scripts/verify.mjs docs/product-plan.html --output-dir <temporary-dir>/product --playwright <playwright-module> --browser <chromium>
node <skill-dir>/scripts/verify.mjs docs/technical-plan.html --output-dir <temporary-dir>/technical --playwright <playwright-module> --browser <chromium>
node <skill-dir>/scripts/verify.mjs docs/python-plugin-protocol.html --output-dir <temporary-dir>/plugin --playwright <playwright-module> --browser <chromium>
```

本次文档检查覆盖目录锚点、10 套配色及刷新恢复、桌面/窄屏布局、无存储和无 JavaScript 回退、打印入口和配色、折叠内容恢复，并人工查看了默认/深色/移动截图与关系图。

验证环境的 Chromium 限制 `file://` 导航，因此将 skill 校验脚本的页面入口临时改为本机 HTTP 预览，保留其余检查；未在该环境验证直接打开本地文件。交付 HTML 无外部运行依赖，验证截图、报告和临时 PDF 不纳入仓库。

文档版本以各文档页标识为准，已分别标注当前实现与后续规划；更新日期：2026-12-12。文档交互检查与应用功能验收分别进行。
