# 四则运算工程开发说明

本说明适用于 `math_arithmetic/`。目录组织参考 Chromium 源码仓库，按产品、可复用组件、第三方源码、构建与测试职责划分。[Chromium 源码仓库](https://github.com/chromium/chromium) · [工程部署与基本使用](../README.md) · [功能文档索引](features/README.md) · [构建与发布指南](BUILD.md) · [交付验收](VALIDATION.md)

## 按职责定位代码

练习网页、会话、界面和浏览器回归在 `practice/`。精确数值运算和浏览器存储在 `base/`，出题、批改、密码验证和计算器适配在 `components/`。`third_party/` 按库保存源码包、版本、来源和许可证。[Calc 来源记录](../third_party/calc/source.json)

`build/` 负责单文件构建、压缩、混淆与校验，`tools/` 提供依赖准备、Pages 发布和局域网服务。`docs/` 保存功能、构建、开发与验收文档，`dist/` 保存构建时生成的两个分发副本。

| 要修改的内容 | 源码入口 |
| --- | --- |
| 页面装配、打开设置和计算器 | [应用入口](../practice/app/App.tsx)、[HTML 母版](../practice/app/shell.html) |
| 功能提示、帮助文档与本地搜索 | [控件提示与手势](../practice/webui/FeatureHint.tsx)、[帮助入口和搜索](../practice/webui/Help.tsx)、[练习帮助条目](../practice/webui/help-content.ts)、[计算器逐控件说明](../components/calculator/help.ts)、[帮助浏览器回归](../practice/test/browser/help_regression.py) |
| 设置表单、虚拟键盘、一屏分页 | [设置面板](../practice/webui/Settings.tsx)、[练习页](../practice/webui/Worksheet.tsx)、[样式](../practice/webui/style.css) |
| 练习恢复、浏览器存储 | [会话](../practice/session/session.ts)、[缓存选择与切换](../base/browser-cache.ts)、[备用存储事务](../base/backup-storage.ts)、[设置窗口的缓存提示](../practice/webui/StorageWarning.tsx) |
| 跨组积分、运行日志 | [积分结算与清零](../practice/session/session.ts)、[运行计时](../practice/session/runtime-log.ts)、[日志保留与存储](../practice/session/log-history.ts)、[日志面板](../practice/webui/RuntimeLog.tsx)、[结算与留存测试](../practice/session/session.test.ts) |
| 有理数运算、档位、随机出题、批改和计分 | [精确运算](../base/math.ts)、[配置](../components/exercise/config.ts)、[生成器](../components/exercise/generate.ts)、[批改](../components/exercise/grade.ts) |
| 难度模式、命名方案 | [五档规则与匹配](../components/exercise/difficulty.ts)、[选择与另存窗口](../practice/webui/DifficultySettings.tsx)、[方案持久化](../practice/session/session.ts) |
| 新组种子、随机序列和浏览器设备信息 | [种子与洗牌](../components/exercise/seed.ts)、[设备信息采集](../practice/session/seed-environment.ts)、[种子单测](../components/exercise/seed.test.ts) |
| 设置密码、解锁、科学计算器本地化 | [口令验证与存储](../components/security/access.ts)、[解锁与修改密码界面](../practice/webui/PasswordDialogs.tsx)、[中文控件](../components/calculator/zh.js) |
| 第三方源码归档、准备及许可 | [第三方清单](../third_party/manifest.json)、[依赖准备](../tools/vendor/prepare.mjs)、[补充许可证](../third_party/licenses/) |
| 构建模式、打包、发布、局域网服务 | [编译开关](../config/build-options.json)、[混淆与封装](../build/release.mjs)、[私有 DOM 名称](../build/private-dom.mjs)、[启动自检](../practice/app/bootstrap.ts)、[构建](../build/build.mjs)、[同步发布](../build/publish.mjs)、[服务](../tools/serve.py) |
| GitHub PR 检查、GitHub Pages 与 GitLab Pages | [PR 检查](../.github/workflows/ci.yml)、[登记与准备](../tools/pages/release.mjs)、[发布清单](../deploy/pages/manifest.json)、[GitHub Actions](../.github/workflows/pages.yml)、[GitLab CI/CD](../.gitlab-ci.yml)、[发布回归](../tools/pages/release.test.mjs) |
| 附件预览的结构差异采样 | [诊断附件生成器](../tools/build-preview-sample.mjs)、[只读采样与结果展示](../tools/preview-sample.js) |
| 摘要、密码派生和本机记录认证 | [原生与软件后端](../base/crypto.ts)、[记录与副本认证](../base/record-auth.ts)、[双模式与篡改回归](../practice/test/browser/protection_regression.py) |
| 单元测试、桌面与移动浏览器验收 | [出题和计分单测](../components/exercise/engine.test.ts)、[密码单测](../components/security/access.test.ts)、[浏览器回归](../practice/test/browser/browser.py)、[存储受限与浏览器重启回归](../practice/test/browser/storage_regression.py) |

## 维护约定

- 鼠标悬停、触屏长按和键盘聚焦使用同一个已保存的 `config.hintDelayMs`。练习、设置和计算器都在严格超过阈值后显示提示。旧记录缺省为 1,000 毫秒。“显示与工具”的竖向滑块和数值框编辑同一项设置，保存后生效。范围为 0.1～10.0 秒，上下调节步长为 0.1 秒。此项是个人显示设置，独立于出题种子、难度方案和手动换组间隔。
- 主页面控件复用 Ant Design Tooltip 的鼠标延时和浮层定位。触屏通过原生 Pointer Events 判断单指长按，允许 8 个 CSS 像素的位移。松手保留提示，捕获该次兼容鼠标事件。滚动、超限位移、多指和系统取消会中止手势。控件的短说明同时用于完整帮助，只有实际题卡接入交互。
- 帮助窗口单独使用 Modal，三个入口按当前场景选章节。Input.Search 提供搜索输入，标题、正文及功能别名在页内匹配。计算器首次打开后，按其现有动作和面板控件标识关联中文条目，取控件与 iframe 的位置复用主页面 Tooltip，在子文档内建立读屏关联。新增功能时同时补充条目和对应的鼠标、触屏及离线验收。

- 同步出题和网页分段出题共用候选迭代器，包括旧算法补题。网页按约 8 毫秒让出主线程，取消后结束迭代。固定种子的逐题结果、错误以及随机抽取顺序须一致。普通答案编辑复用题面与测量卡片，真实题区或输入栏形态变化时仍须测量。性能对照用成品在同一浏览器中交错采样。[性能回归](../practice/test/browser/performance.py)

- 在上述源码入口编辑功能。通用界面优先使用 React 和 Ant Design。出题与批改组件独立于页面，按精确有理数判断整数、有限小数和等值分数。保留现有练习的存储键、种子解释和首次及最新成绩的含义。
- 跨组积分使用当前模式的计分开关与当时的每题加扣分值，按首次批改结算。统一批改的空题及未填完整均计错。认证练习记录的可选 `points` 字段使用精确十进制字符串，缺省按 0。结算、清零都以最近的已认证记录为准，保留各题首次批改标记。关闭计分期间和旧记录中已经批改的题视为已处理。
- 并发提交时从已认证副本重新合并同组各题的修改。共享 IndexedDB 在本地练习值写入前比较并提交修订。Web Locks 不可用时，需要更新本地原值的标签页按短期写入票据排序，进入写入时再比较原值。浏览器回归覆盖两页同时批改不同题、同时提交同题和清零后的旧页保存。
- 启动阶段在内存中计时，通过外壳和业务资源自检后再接入日志存储。每次操作使用单调时钟，日志保存事件名称、结果、耗时和简短摘要。日志读取使用内存快照，按 7 天和 1,000 条双重上限淘汰。日志与练习使用独立存储，设置页显示两者的实际后端。
- “总题数”对应每组生成的题目数 `count`，默认标准档 20 题，加减与乘除数量级均默认 100 档。换组或修改字号时，先检查展开键盘能否放下完整单题。通过检查后，用实际键盘状态下的可见宽高重新测量并按真实行高排满，末页显示余题。恢复已有练习时使用其保存的总题数和档位。
- 页头“换一组”在空白、部分作答和已批改时都直接进入换组流程。鼠标、触屏和键盘共用 1 秒最小触发间隔，按单调时钟比较两次有效手动换组的开始时间。被忽略的点击保留原时间戳。按钮仅在出题和排版预检期间禁用并灰显，准备完成即恢复。成功换组后显示新组的空白作答并结转累计积分。
- “总运算次数”按每题的二元运算符计数，默认 3～5 次。默认分开设置，每种运算 0～2 次。打开合并开关后，加减合计、乘除合计各默认 1～3 次。两种模式分别保留输入，只用当前模式的次数与总范围共同出题。没有交集时提示用户调整。旧记录缺少总范围时按原四项次数推导上下限，保留原种子的随机抽取顺序。
- 五档难度预设出题规则和总题数，从入门到挑战依次是 10、15、20、25、30 题，标准档与默认规则一致。命名方案保存两套运算次数和当前计数模式。另存仅更新已认证练习记录的可选 `customPresets` 列表，旧记录缺省按空列表。同名更新须核对用户确认的版本。普通作答、换组和清零从最新认证记录保留方案。已应用的命名方案使用可选 `config.presetName`，种子和换组判断沿用 `generationKey`。
- 新练习按精确有理数检查每个除法节点，优先选商不等于 1 的题。若重试后仍有商为 1 的步骤，采用候选中这种步骤最少的有效题，兼容仅能出 `1 ÷ 1` 的配置。若所有答案形式均未生成有效候选，尝试用原算法和同一种子补足当前题号。新组随种子保存出题器版本，缺少版本的练习按原算法恢复，以保持题目和作答一一对应。
- v3 只在创建新组时采集种子材料。系统与硬件信息按页复用，可选异步查询并行执行，各限时 200 毫秒。每组新取 128 位随机数，本页复用独立的 128 位盐。组号、时间、`generationKey(config)` 和可见的系统、CPU、GPU 信息按具名字段参与 Fisher–Yates 洗牌，交换下标使用密码学随机数和拒绝采样。将排列后的 UTF-8 JSON 取 SHA-256 前 16 字节，保存为 32 个小写十六进制字符。v3 按大端字节序将其读为四个 32 位整数，初始化 `xoshiro128**`。已有 v1、v2 练习按各自原序列重放。设备明细和页面盐只在内存中使用。
- 分数作答保留普通分数的旧双栏格式，带分数使用整数、分子、分母三栏。切换只根据学生已填的值转换，统一和实时批改均用精确有理数判断。键盘切栏、翻页测量、恢复和首次及最新成绩都要识别这两种输入格式。
- 工程管理的直接、传递、平台可选和测试依赖共用归档规则。源码包直接位于 `third_party/<库>/`，归档文件名带版本或修订，同级维护来源、摘要、许可和配方。共享同一上游修订的包引用同一归档。主归档或子模块达到 90 MiB 时，以 `archiveFile`、`archiveUrl`、`archiveSize` 和 SHA-256 登记为下载输入。工程管理的 npm 包按带作用域的名称统一为一个版本，已随 Calc 上游发行件内嵌的版本按其锁文件登记。仅能核对发行件时在来源记录登记具体缺项。npm 锁文件、第三方清单和来源记录一起维护。Calc 的应用侧适配位于 `components/calculator/`，升级时同步离线回归。
- 页面载入时恢复练习并记住自定义密码状态。“设置”和“调整字号”共用入口。已确认免密且缓存可用时，入口只做临时写入能力探测，从页面内存打开面板，练习和密码记录读取次数为零。跨标签页改密及往返缓存恢复时同步密码状态。已保存的验证记录无效时阻止解锁。
- 常规本地存储沿用原有两个 v1 键。读写受限时依次选择 IndexedDB、标签页缓存和内存。切换时携带可读取的练习和密码验证值，设置或解锁窗口使用黄色警告说明保留期限。显式保存设置待缓存写入完成后关闭面板，恢复常规存储时核对备用记录对应的原值。浏览器测试要覆盖写入配额不足、独立标签页、实际重启与原密码保护。
- 在设置内可创建或更改密码，长度按 Unicode 码点计为 1～10，输入与确认须一致。解锁和设密在表单提交时读取实际输入值，逐字符精确校验并支持自动填充。保存沿用原存储键、随机盐及 PBKDF2-SHA-256 验证格式，使旧版自定义密码直接生效。
- 使用 `npm run build` 同步根目录 `index.html` 和 `dist/index.html`、`dist/math_arithmetic.html` 两个发布副本。Git 跟踪根目录的兼容入口，`dist/`、展开源码、npm 发行件、wheel、预构建工具和缓存按忽略规则管理。发布成功时清理旧文件名和分拆页面产物。局域网服务通过现有成品继续响应旧地址。发行 HTML 内嵌脚本、样式、计算器与许可，复制单个文件即可运行。计算器脚本在用户打开计算器时执行。[Git 忽略规则](../.gitignore)
- Pages 登记使用同一组已暂存的构建输入和根目录成品。流水线按 Git 索引和整文件 SHA-512 判断是否复用，回退调用标准构建。两端只上传 `out/pages/index.html`，从默认分支自动发布或手动发起，并在提交发布前检查远端默认分支的最新提交。[托管流程](BUILD.md#pages-发布与回退)
- 发布入口在加载编译器前用 Node.js、npm 和系统 `tar` 准备依赖，依次使用已校验缓存、工程内的源码包和锁定下载，网络或 HTTP 请求失败时从离线包读缺件。离线包导出和读取共用 `MATH_DEPS_BUNDLE`，相对路径以仓库根目录为基准，默认使用 `out/vendor-inputs.tar.gz`，也可指定服务器挂载文件的绝对路径。类型检查、单测和发布核验按各自所需准备输入。`npm run vendor:verify` 核对源码档案，`npm run deps:offline` 禁用联网，`npm run vendor:bundle` 导出本宿主发行输入。CPython 3.12 的验收环境可单独准备。[首次构建](BUILD.md#首次构建与离线包)
- 调整路径或发布形式时，同时核对导入、npm 命令、旧入口和文档链接。类型检查和组件单测分别使用 `npm run check` 与 `npm test`。发布改动用根目录、`dist/`、空目录中的独立副本和局域网入口运行浏览器回归，并核对各份成品的字节数和 SHA-512。
- 根 README 只维护工程部署和基本使用。功能变化时更新对应专题，功能新增或改名时同步更新索引。构建、发布和回归命令维护在构建指南，源码路径维护在本说明，实测结果和成品摘要写入验收记录。[功能文档索引](features/README.md) · [构建与发布指南](BUILD.md) · [验收记录](VALIDATION.md)

- 构建默认读取 `config/build-options.json` 的 `webCrypto.enabled`。`--with-web-crypto` 和 `--no-web-crypto` 互斥。禁用版本在打包时替换原生模块，两个版本共用 SHA-512、HMAC-SHA-256、8 万轮 PBKDF2-SHA-256 和安全随机数格式。
- 自有代码、私有 DOM 名称在构建时转换，第三方接口、可访问名称、表单关联和存储键保持兼容。测试通过 `out/dom-names.json` 定位私有节点。发布后的 HTML 自检必须先于应用执行和存储访问。资源段使用 XZ 6、CRC32 和压缩前后双重 SHA-512，计算器延迟解压。
- 普通浏览器、金山文档和已采样的飞书网页附件使用同一份 HTML。构建按完整 DOM 生成三份 SHA-512 基线。原版模板的第二个 head 子节点是唯一的 CSP 标签。金山基线用实测固定注释替换该节点。飞书基线按已核对的四个节点重建 CSP、权限脚本、head 样式和 head 之后的打印样式，所有字节和节点顺序均参加整树摘要。压缩采样归档只供构建与测试使用。三个摘要存入同一 v3 摘要槽。运行时从实际 DOM 一次计算整树摘要，未知外壳在练习、日志存储和资源解压前中止。匹配预览时显示对应的常驻黄色警告并记录一条控制台警告。飞书预览限制子页面，点科学计算器时提示下载原文件到浏览器使用。[外壳规则](../base/release-shell.ts) · [构建实现](../build/release.mjs) · [采样验收](VALIDATION.md)
- 腾讯文档小程序已实测可单独导入当时的单文件成品并直接打开练习。“正在启动练习”是 HTML 母版的静态提示。文档预览停在此处时，正文直接提供原始附件和浏览器网址两种打开方式。遇到预览问题，可运行 `node tools/build-preview-sample.mjs`，在同一设备和入口打开 `out/diagnostics/math-preview-sample.html`。结果中的“外壳匹配 原版”、4/4 和 0 处差异只对应本次结构采样。可作答的启动样本以 0/5 为静态初值，读取完整 DOM 快照后才写入 1/5。正式练习以首题作答框出现为启动成功。[手机采样及本地对照](VALIDATION.md#2026-12-04-腾讯文档小程序的启动等待提示)
- 各版的 v3 摘要槽按本次编译结果填写。飞书启动识别用的 CSP 取自构建所读取的已登记采样。写发布入口前，以最终 UTF-8 HTML 复算三个外壳、清单、资源长度和压缩前后 SHA-512，核对本次编译的挂载／许可 ID 及主页面和计算器的 CSP 脚本指纹。独立复核用 `npm run verify:release`。跨版回归用 `protection_regression.py --preview-update` 依次传入两份或更多成品，定位作答控件使用可访问名称，覆盖私有 DOM 名称变更及单个宿主混用旧摘要。[发布核验](../build/verify-release.mjs) · [预览回放](../practice/test/browser/preview_fixtures.py)
- XZ 解码策略对固定的已知输入进行实际解压，每页选择一次。原生与纯 JavaScript 实现使用同一个锁定的解码核心及相同的长度、CRC32、SHA-512 边界。只有环境探测失败会切换后端，业务资源校验失败须停止加载对应内容。首次构建用锁定的官方 Binaryen 133 生成 JavaScript 解码器，核对输出摘要后写入忽略目录。[解码策略](../components/compression/xz.ts) · [来源和重建方法](../third_party/xz-decompress/README.md)
- 校验记录时先验证本机认证信息、记录版本、修订号和备用副本对应的原值，再选择或写回。首次升级只接纳结构有效的旧记录。设置密码验证值不能因缓存损坏而消失。局部提交通过带认证的临时记录续写。所有练习副本失效时，等用户选择开始新练习后再保存新组。
