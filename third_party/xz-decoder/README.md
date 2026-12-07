# XZ Embedded JavaScript decoder

This ES module is the ahead-of-time translation of the exact XZ decoder embedded in the locked xz-decompress 0.2.3 distribution. Source and generated SHA-256 values and the Binaryen revision are recorded in [source.json](source.json). The upstream MIT, public-domain and allocator notices are included in the [release notices](../licenses/xz-decompress-0.2.3.txt).

The generated module uses JavaScript typed arrays. The application loads it on demand when the known-answer XZ probe cannot use WebAssembly. Both strategies use the same context ABI. Regular builds verify the archived inputs locally.

To reproduce the generated source, run the following command from the project root with the Binaryen 110 executables from the recorded revision.

```sh
node build/xz-decoder.mjs /path/to/binaryen/bin
```
