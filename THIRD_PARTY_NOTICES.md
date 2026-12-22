# 四则运算练习的第三方许可

自研代码按 Apache-2.0 发布。离线 HTML 的许可模板保留实际打包的 npm 组件、Calc 和 Math.js 的原始声明。可在 HTML 源码中搜索 `Apache License`。复制网页时应保持声明完整。

| 随网页提供的组件 | 来源与版本 | 许可和修改范围 |
| --- | --- | --- |
| 界面、图标与哈希 | React、Ant Design、@noble/hashes，精确版本见 [npm 锁](package-lock.json) | MIT。构建使用打包、压缩和名称转换，保留各作者声明。 |
| 计算器 | [Calc](https://github.com/Develifture/scientific-calculator/tree/f79fbd8a20fbc2e152867811500bfb63212ef5e9) | MIT。使用上游计算器，增加中文界面、交互和离线封装。 |
| 数学引擎 | [Math.js 13.2.3](https://github.com/josdejong/mathjs/tree/v13.2.3) | Apache-2.0。使用 Calc 内的浏览器发行件，保留上游 NOTICE 和依赖声明。Fraction.js 采用其 MIT 选项。 |
| XZ 解码 | [xz-decompress 0.2.3](https://github.com/httptoolkit/xz-decompress) | MIT，附 XZ Embedded 和 walloc 声明。离线构建另用 Binaryen 生成 JS 兼容实现。 |

完整的 [来源索引](third_party/manifest.json) 和 [Math.js 内嵌依赖记录](third_party/mathjs/source.json) 列出版本、来源及归档位置。压缩、编译及测试工具按各自原许可保留在第三方目录中，不随网页作为应用运行。单独复制第三方源码时请保留对应目录内的版权、许可和修改标记。
