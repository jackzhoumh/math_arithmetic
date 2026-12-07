import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { defaults, generationKey } from './config.ts';
import { newSeed, seeded128, shuffleSeedFields } from './seed.ts';
import { getSeedEnvironment } from '../../practice/session/seed-environment.ts';

test('four named fields give one permutation per possible sequence of uniform choices', () => {
  const permutations = new Set<string>();
  const fields = [['a', 1], ['b', 2], ['c', 3], ['d', 4]];
  for (let first = 0; first < 4; first++) for (let second = 0; second < 3; second++) for (let last = 0; last < 2; last++) {
    const draws = [first, second, last];
    const shuffled = shuffleSeedFields([...fields], () => draws.shift()!);
    assert.deepEqual(draws, []);
    assert.deepEqual(shuffled.slice().sort(), fields);
    permutations.add(JSON.stringify(shuffled));
  }
  assert.equal(permutations.size, 24);
  // For three choices 0xffffffff is outside the last complete bucket. For two it is valid.
  const boundary = [0xffffffff, 0xfffffffe, 0xffffffff];
  assert.deepEqual(shuffleSeedFields([1, 2, 3], () => boundary.shift()!), [1, 2, 3]);
  assert.deepEqual(boundary, []);
});

test('v3 interprets all four big-endian words using the xoshiro128** 1.1 reference sequence', () => {
  const sequence = (seed: string) => {
    const draw = seeded128(seed);
    return Array.from({ length: 8 }, () => draw() * 2 ** 32);
  };
  const reference = sequence('00000001000000020000000300000004');
  assert.deepEqual(reference, [0x2d00, 0, 0x5a7080, 0x4389d80, 0x79199d9b, 0x61963b24, 0x4cb9b57a, 0xde9d7431]);
  for (let i = 0; i < 4; i++) {
    const words = ['00000001', '00000002', '00000003', '00000004'];
    words[i] = '80000000';
    assert.notDeepEqual(sequence(words.join('')), reference);
  }
  const text = '算术·🌙';
  assert.deepEqual(sequence(text), sequence(createHash('sha256').update(text).digest('hex').slice(0, 32)));
  assert.ok(sequence('0'.repeat(32)).some(word => word !== 0));
});

test('fresh seed digests the shuffled fields, a page salt and only the active rules', t => {
  const environment = { os: { name: '测试系统', version: '3.1' },
    cpu: { architecture: 'arm', bitness: '64', logicalProcessors: 8 }, gpu: '测试显卡' };
  const octets = [0x11, 0x22, 0x22, 0x22, 0x33];
  let draws: number[] = [];
  t.mock.method(crypto, 'getRandomValues', (array: Uint8Array | Uint32Array) => {
    if (array instanceof Uint32Array) {
      assert.equal(array.length, 1);
      assert.ok(draws.length);
      array[0] = draws.shift()!;
    } else {
      assert.equal(array.length, 16);
      assert.ok(octets.length);
      array.fill(octets.shift()!);
    }
    return array;
  });
  t.mock.method(Date, 'now', () => 1700000000000);
  t.mock.method(performance, 'now', () => 321.5);
  const fields = Object.entries({ random: '22'.repeat(16), salt: '11'.repeat(16), ...environment,
    time: [1700000000000, 321.5], rules: generationKey(defaults), group: 7 });
  const digest = (ordered: typeof fields) => createHash('sha256').update(JSON.stringify(ordered)).digest('hex').slice(0, 32);
  // Keep all but the first swap in place. The expected payload is assembled independently.
  const sample = (config = defaults, firstSwap = 0) => {
    draws = [firstSwap, 6, 5, 4, 3, 2, 1];
    const seed = newSeed(7, config, environment);
    assert.deepEqual(draws, []);
    return seed;
  };
  const expected = [...fields];
  [expected[7], expected[0]] = [expected[0], expected[7]];
  const first = sample();
  assert.equal(first, digest(expected));
  assert.equal(sample({ ...defaults, mathSize: 40, calculator: true, scheme: 'percent',
    familyRanges: { add: [0, 0], mul: [0, 0] } }), first);
  assert.equal(sample(defaults, 7), digest(fields));
  assert.notEqual(sample(), first);
  assert.deepEqual(octets, []);
});

test('missing or denied hints retain the reported OS, CPU and WebGL renderer and release the context', async t => {
  let probes = 0, released = 0;
  t.mock.getter(globalThis, 'navigator', () => ({
    userAgent: 'Mozilla/5.0 (Linux; Android 16; Tablet)', platform: 'Linux aarch64', hardwareConcurrency: 6,
    userAgentData: { getHighEntropyValues: async () => { probes++; throw new Error('denied'); } }
  }));
  const documentBefore = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const gl = {
    RENDERER: 1,
    getExtension(name: string) {
      if (name === 'WEBGL_debug_renderer_info') return { UNMASKED_RENDERER_WEBGL: 2 };
      if (name === 'WEBGL_lose_context') return { loseContext() { released++; } };
    },
    getParameter: (parameter: number) => parameter === 2 ? 'Reported GPU' : 'Generic renderer'
  };
  Object.defineProperty(globalThis, 'document', { configurable: true,
    value: { createElement: () => ({ getContext: () => gl }) } });
  t.after(() => {
    if (documentBefore) Object.defineProperty(globalThis, 'document', documentBefore);
    else Reflect.deleteProperty(globalThis, 'document');
  });
  const result = getSeedEnvironment();
  assert.equal(getSeedEnvironment(), result);
  assert.deepEqual(await result, {
    os: { name: 'Android', version: '16' },
    cpu: { architecture: 'aarch64', bitness: undefined, logicalProcessors: 6 }, gpu: 'Reported GPU'
  });
  assert.equal(probes, 1);
  assert.equal(released, 1);
});
