# XZ 解码器来源与生成方式

发布构建从锁定的 xz-decompress 0.2.3 发行件取出原始 WASM，校验 SHA-256 后用官方 Binaryen 133 的 `wasm-dis` 和 `wasm2js -O` 生成纯 JavaScript 解码器。原始源码和两个子模块的归档登记在 [source.json](source.json)。输入与输出摘要在 [decoder.json](decoder.json)，工具修订和发行件摘要在 [Binaryen 来源记录](../binaryen/source.json)，上游许可在 [发布许可](../licenses/xz-decompress-0.2.3.txt)。

生成文件位于 `out/vendor-cache/generated/xz-decoder/`。浏览器在已知输入探测发现 WebAssembly 解码不可用时加载该模块。两种方式使用同一套上下文 ABI。

首次执行 `npm run build` 会准备所需工具并生成该文件。使用同一官方工具单独重建时，在工程根目录运行 `node build/xz-decoder.mjs /path/to/binaryen/bin`。
