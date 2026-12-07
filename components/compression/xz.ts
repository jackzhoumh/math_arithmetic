/** XZ/CRC32 section reader for the two implementations of xz-decompress's context ABI. */
type Decoder = typeof import('../../third_party/xz-decoder/decoder.generated.js');
type Bytes = Uint8Array<ArrayBuffer>;
declare const __XZ_WASM__: string;

const probe = '/Td6WFoAAAFpIt42AgAhARYAAAB0L+WjAQARZm91ci1vcGVyYXRpb25zLXh6AAAAt/XjKAABJhJHR+EQkEKZDQEAAAAAAVla';
const probeText = 'four-operations-xz';
export function fromBase64(data: string): Bytes {
  const bytes = Uint8Array as Uint8ArrayConstructor & { fromBase64?: (text: string) => Bytes };
  if (typeof bytes.fromBase64 === 'function') return bytes.fromBase64(data);
  const text = atob(data);
  const result = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) result[i] = text.charCodeAt(i);
  return result;
}

/** Mirrors the upstream XzContext layout: buffer size, in ptr/pos/size, out ptr/pos. */
function decode(core: Decoder, input: Bytes, size: number): Bytes {
  if (!Number.isSafeInteger(size) || size < 0 || input.length < 32 || input.length % 4 ||
      input[6] !== 0 || input[7] !== 1 || input.at(-4) !== 0 || input.at(-3) !== 1) {
    throw Error('无效的 XZ/CRC32 资源');
  }
  const output = new Uint8Array(size);
  const context = core.create_context();
  if (!context) throw Error('无法分配 XZ 解码上下文');
  let supplied = 0, written = 0;
  try {
    for (;;) {
      let state = new Uint32Array(core.memory.buffer, context, 6);
      if (state[2] === state[3]) {
        const length = Math.min(input.length - supplied, state[0]);
        new Uint8Array(core.memory.buffer, state[1], length).set(input.subarray(supplied, supplied + length));
        core.supply_input(context, length);
        supplied += length;
        state = new Uint32Array(core.memory.buffer, context, 6);
      }
      const position = state[2];
      const result = core.get_next_output(context);
      // The allocator may grow or replace the underlying memory during decoding.
      state = new Uint32Array(core.memory.buffer, context, 6);
      if (result !== 0 && result !== 1) throw Error('XZ 数据或 CRC32 校验失败');
      const count = state[5];
      if (count > state[0] || count > size - written) throw Error('XZ 输出超出发布长度');
      output.set(new Uint8Array(core.memory.buffer, state[4], count), written);
      written += count;
      state[5] = 0;
      if (result === 1) {
        if (written !== size || supplied !== input.length || state[2] !== state[3]) throw Error('XZ 资源长度不符');
        return output;
      }
      if (!count && state[2] === position) throw Error('XZ 输入提前结束');
    }
  } finally { core.destroy_context(context); }
}

function checked(core: Decoder): Decoder {
  const clear = decode(core, fromBase64(probe), probeText.length);
  if (new TextDecoder().decode(clear) !== probeText) throw Error('XZ 解码器自检失败');
  return core;
}

async function selectDecoder(): Promise<Decoder> {
  try {
    const {instance} = await WebAssembly.instantiate(fromBase64(__XZ_WASM__), {});
    return checked(instance.exports as unknown as Decoder);
  } catch {
    // This single known input also detects hosts exposing instantiate but rejecting compilation.
    return checked(await import('../../third_party/xz-decoder/decoder.generated.js'));
  }
}

let selected: Promise<Decoder> | undefined;
export class XzUnavailable extends Error {}

export async function unpackXz(input: Bytes, size: number): Promise<Bytes> {
  selected ??= selectDecoder().catch(() => { throw new XzUnavailable('当前环境无法使用练习资源解码器。'); });
  return decode(await selected, input, size);
}
