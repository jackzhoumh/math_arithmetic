# 四则运算构建与发布

## 构建与验证

在工程根目录使用 Node.js 22.18 或以上版本、npm 和系统 `tar`。网页使用 TypeScript、React 19 和 Ant Design 6，构建入口会准备锁定的依赖。以下命令依次生成网页、核对依赖、检查类型、运行测试并复核成品。[npm 命令](../package.json)

```sh
npm run build
npm run vendor:verify
npm run check
npm test
npm run verify:release
```

构建将同一份 HTML 写入三个位置。根目录的 `index.html` 随 Git 分发，`dist/index.html` 和 `dist/math_arithmetic.html` 是可独立复制的发布副本。`dist/`、依赖缓存和中间产物由 Git 忽略。页面内嵌练习应用、样式、计算器和开源许可。[仓库成品](../index.html) · [发布文件列表](../build/publish.mjs) · [Git 忽略规则](../.gitignore)

## 首次构建与离线包

第三方源码包、许可和来源记录位于 `third_party/<库>/`，归档名和来源记录中注明版本或修订。达到 90 MiB 的源码归档按锁定的 HTTPS 地址下载到 `out/vendor-cache/`，校验归档名、字节数和 SHA-256。工程管理的同名 npm 包统一到一个版本，发行件按锁定 URL 和 SHA-512 核验。Calc 内嵌 Math.js 的运行时依赖按上游锁文件登记。`npm run vendor:verify` 核对目录、版本、归档和许可摘要，并获取清单中需要验证的下载归档。[第三方清单](../third_party/manifest.json)

`npm run build` 优先使用已校验缓存和工程内的源码包，缺件时尝试锁定下载。网络或 HTTP 请求失败后，构建会从离线包补齐输入。缺件或摘要不符时，错误会指出具体的库和文件。npm 从已校验的本地发行件安装，Calc 源码和 JavaScript XZ 解码器按需准备到缓存中。[依赖准备入口](../tools/vendor/prepare.mjs)

1. 在与目标平台相同的联网机器上运行 `npm run vendor:bundle`，打包该宿主所需的 Calc 源码、npm 发行件和 Binaryen 工具。需要浏览器验收环境时用 `npm run vendor:bundle -- --browser`，包中会额外包含 Python wheel。
2. 将归档复制到目标工程的 `out/vendor-inputs.tar.gz`。导出、离线准备和构建回退共用 `MATH_DEPS_BUNDLE`，相对路径从仓库根目录解析，服务器也可指定已挂载归档的绝对路径。已有离线包可按文件摘要复用，缺少当前宿主的 Binaryen 133 发行件时须先补齐。
3. 在目标工程根目录运行以下命令。若需同时准备浏览器测试解释器，将第一行换成 `npm run deps:offline -- --browser`。

```sh
npm run deps:offline
MATH_DEPS_OFFLINE=1 npm run build
```

Binaryen 133 的官方发行件按宿主锁定摘要，覆盖 Linux x64、Windows x64、macOS x64 和 macOS arm64。浏览器回归还需 CPython 3.12、宿主已有的 Chromium 或 WebKit 及相应系统库。[Binaryen 来源记录](../third_party/binaryen/source.json) · [浏览器回归](#浏览器回归)

## Web Crypto 构建开关

默认构建启用 Web Crypto。在构建配置中将 `webCrypto.enabled` 设为 `false` 可更改默认值。下列参数仅覆盖本次构建，同时传入两个相反参数会在发布前报错。[构建配置](../config/build-options.json)

| 命令 | 生成的网页 |
| --- | --- |
| `npm run build -- --with-web-crypto` | 优先使用浏览器的 `crypto.subtle`。普通局域网 HTTP 环境缺少该接口或浏览器缺少所需算法时，对应运算自动使用内嵌 JavaScript 实现。 |
| `npm run build -- --no-web-crypto` | 编译时移除 `SubtleCrypto` 实现。摘要、记录认证和设置密码派生均在本地 JavaScript 中执行。 |

两种版本都通过 `crypto.getRandomValues` 生成安全随机数，共用密码验证与练习记录格式，在原网页地址换版后可继续练习。[SubtleCrypto 浏览器说明](https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto)

## 单文件发布与校验

同一份 HTML 含原版、金山文档小程序和已采样的飞书网页附件三份外壳摘要。金山预览用固定注释替换 CSP 标签，飞书预览会调整 CSP 与节点顺序，加入权限脚本和两段样式。启动器核对四个宿主节点的指纹和整树 SHA-512，脚本全文、样式、属性、空格与位置都参与校验。只有匹配本次登记的结构才会加载练习。[启动校验](../practice/app/bootstrap.ts) · [预览环境与打开方式](features/attachment-preview.md)

每次构建从本版脚本、样式、私有 DOM 名称和资源清单生成三个摘要。写入发布入口前，以最终 HTML 复核摘要槽、挂载节点、清单、资源压缩前后的 SHA-512，以及主页面和计算器的 CSP 脚本指纹。网页内容或混淆指纹变化时可沿用已核对的宿主指纹。`npm run verify:release` 可独立核对磁盘上的三个成品，输出整文件和三个外壳的 SHA-512。[发布核验](../build/verify-release.mjs)

样式、练习应用和计算器各占一段 XZ/LZMA2 6 级压缩数据。启动器先核对清单和全部压缩段的长度与 SHA-512，再用固定的 XZ/CRC32 样本探测解码能力。WASM 不可用或实例化失败时，使用内嵌的纯 JavaScript 解码器。解压时核对 CRC32、输出长度和原文 SHA-512，计算器在首次打开时才解压。解码器选择独立于 Web Crypto 开关。[XZ 读取器](../components/compression/xz.ts) · [解码器来源](../third_party/xz-decompress/README.md)

金山基线只校验启动时的文档结构。预览中原 HTML 的 CSP 标签已缺失，脚本、表单、网络和内嵌页面权限由宿主决定。结构摘要不能认证宿主身份，设置仍按原密码规则解锁。已获同源执行权限的代码可能接触输入或影响显示的成绩。项目方需要控制 CSP 时，可通过受控网页入口下发策略响应头。[CSP 交付规范](https://www.w3.org/TR/CSP3/#policy-delivery)

构建会打印成品字节数和整文件 SHA-512。可执行 `sha512sum index.html dist/index.html dist/math_arithmetic.html`，与独立取得的发行摘要核对。局域网服务可用 `python3 serve.py --port 8766` 启动，端口可按需修改。服务还将旧地址 `/math.html`、`/dist/math.html` 分别映射到根目录和 `dist/` 的 `index.html`，并提供旧分拆页面的兼容资源。[局域网服务](../tools/serve.py) · [交付验收](VALIDATION.md)

## 附件预览诊断

预览一直停在等待文字，或提示「网页结构与已登记外壳不匹配」时，在已准备构建依赖的工程中运行 `node tools/build-preview-sample.mjs`。在出现问题的同一设备上，以原来的方式打开生成的 `out/diagnostics/math-preview-sample.html`。

- 出现「附件预览诊断结果」时，截取包含资源段计数和结构差异的结果页。
- 一直显示「正在生成附件预览诊断」时，回报「诊断未启动」。若确定宿主改写规则已变化，核对新样本并更新登记，再重新构建。[诊断生成器](../tools/build-preview-sample.mjs) · [手机采样记录](VALIDATION.md#2026-12-04-腾讯文档小程序的启动等待提示)

## Pages 发布与回退

GitHub Pages 和 GitLab Pages 使用 Linux x64、Node.js 22.23.1 和项目的锁定依赖。流水线以 Git 索引中的构建输入 SHA-256、根目录 HTML 的 SHA-512 核对发布清单。匹配时直接复用仓库中的网页，缺少匹配成品时执行标准构建，只把首页放入 `out/pages/`。单独修改根 README、`docs/`、测试或流水线时，可沿用原清单。[发布清单](../deploy/pages/manifest.json) · [登记与发布脚本](../tools/pages/release.mjs)

先将本次发布所用的构建输入加入 Git 暂存区，确认工作树中的这些输入和索引一致，再运行以下步骤。若已有可追溯到这组输入的成品，可从暂存 `index.html` 的步骤开始。登记脚本按现有依赖锁准备校验工具。

```sh
npm run build
git add -- index.html
node tools/pages/release.mjs register
git add -- deploy/pages/manifest.json
```

将构建输入、根目录成品和清单放在同一提交中。可在临时检出运行 `node tools/pages/release.mjs prepare` 预演，查看 `out/pages/index.html` 和终端输出的整文件 SHA-512。若触发回退构建，该检出也会生成标准发布副本。

- **GitHub Pages**　在「Settings → Pages」将 Source 设为「GitHub Actions」。默认分支推送会触发发布，也可在「Actions → Deploy GitHub Pages」选择默认分支手动运行。从 `github-pages` 部署环境打开站点。[GitHub 工作流](../.github/workflows/pages.yml)
- **GitLab Pages**　在 GitLab.com 或 GitLab 17.10 及以上自管实例上启用 Pages，使用支持 Docker 镜像的 Linux x64 Runner。默认分支推送会触发发布，也可在「Build → Pipelines」选择默认分支运行，从「Deploy → Pages」打开站点。[GitLab 流水线](../.gitlab-ci.yml)

发布前流水线会核对远端默认分支的最新提交。上线后从站点下载首页，用 `sha512sum` 与对应流水线记录比对。若线上验收失败，在默认分支用新提交恢复上次通过验收的构建输入、成品和清单，让站点重新发布。若上次由 CI 重建，则用恢复后的输入重新生成。

GitHub PR 检查在合并结果上核对依赖归档、检查类型、运行单测、完整构建并校验成品。更新 npm 依赖时，将锁文件、对应源码归档和来源记录随同一个 PR 提交。[PR 工作流](../.github/workflows/ci.yml)

## 浏览器回归

`npm run deps:browser` 按摘要安装 Playwright 和 greenlet，并打印隔离环境的 Python 路径。以下命令中的 `python3` 请替换为该解释器，`--executable` 可指定已有浏览器。练习和存储回归需要先在另一终端从根目录运行 `python3 serve.py`。回归使用独立浏览器配置，覆盖作答、批改、免密进入、首次设密、改密和记录恢复。[练习回归](../practice/test/browser/browser.py) · [存储回归](../practice/test/browser/storage_regression.py)

```sh
python3 practice/test/browser/browser.py --browser webkit
python3 practice/test/browser/browser.py --browser chromium
python3 practice/test/browser/storage_regression.py --browser webkit
python3 practice/test/browser/storage_regression.py --browser chromium
```

帮助回归默认打开根目录离线成品，`--base` 可指定局域网网址或另一份 HTML 的文件地址。它检查提示的时间边界、滑块的 0.1 秒步长、滑动取消、长按后的下一次点按，以及计算器说明、搜索和关闭帮助后恢复编辑。[帮助回归](../practice/test/browser/help_regression.py)

```sh
python3 practice/test/browser/help_regression.py --browser chromium
python3 practice/test/browser/help_regression.py --browser webkit
```

性能脚本交错打开两份成品，测量首题显示、带 1,000 条日志的恢复、10 题和 60 题的输入保存，以及复杂换组时的首题可见时间和最长计算片段。默认每版采样 7 次冷启动和换组，每种题量采样 30 次输入。下面的示例也可使用 `--browser webkit`。[性能对照脚本](../practice/test/browser/performance.py)

```sh
python3 practice/test/browser/performance.py --browser chromium --before /tmp/previous/index.html --after index.html
```

保护功能回归分别读取旧版、原生密码学优先版和纯 JavaScript 版的 HTML。下例中的临时路径需指向实际保存的成品。加 `--measure` 可在全新离线浏览器上下文中分别测量五次首题显示和首次打开计算器的耗时。[保护与换版回归](../practice/test/browser/protection_regression.py)

```sh
python3 practice/test/browser/protection_regression.py --browser chromium \
  --baseline /tmp/old/index.html --native /tmp/native/index.html --software /tmp/software/index.html
```

验证连续换版时，按发布时间传入两份或更多支持三种外壳的成品。脚本在同一地址依次加载，覆盖飞书隔离内嵌、金山缺少 WASM、旧摘要拒绝，以及可用存储下的作答、积分和设置密码恢复。

```sh
python3 practice/test/browser/protection_regression.py --browser chromium --preview-update /tmp/previous/index.html index.html
python3 practice/test/browser/protection_regression.py --browser webkit --preview-update /tmp/previous/index.html index.html
```

## 预览基线与离线回放

发布格式 v4 为原始 HTML、飞书和金山文档分别保留 SHA-512 摘要。原始网页保留 CSP，金山入口要求在对应位置出现已登记的完整替换注释。飞书入口从同一次启动快照核验四个实际节点的完整内容、属性和次序，然后校验带位置标记和宿主指纹的整页。任一校验不通过就停止。预览结构校验不能证明文件来源，分发时请另行核对可信渠道提供的整文件摘要。

正常构建、发布和打开网页均不需要飞书原始脚本。只有回放真实宿主的测试需要将环境变量 `FEISHU_TEST_CAPTURE` 指向仓库外的、获准用于测试的 gzip 样本。测试在使用前核对固定的 SHA-512，缺失或不符时会明确报错。不要把宿主脚本、样本或含样本的测试网页加入仓库。测试记录需要区别本地回放与真实客户端结果。
