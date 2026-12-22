export interface Rational { n: bigint; d: bigint }
export type Op = '+' | '-' | '*' | '/';
export const ops: Op[] = ['+', '-', '*', '/'];
export const symbols: Record<Op, string> = { '+': '+', '-': '−', '*': '×', '/': '÷' };

export function rational(n: bigint, d = 1n): Rational {
  if (d === 0n) throw new Error('分母不能为 0');
  if (d < 0n) { n = -n; d = -d; }
  if (d === 1n) return { n, d };
  if (n === 0n) return { n: 0n, d: 1n };
  let a = n < 0n ? -n : n;
  if (a <= 0x7fffffffn && d <= 0x7fffffffn) {
    // Both operands and every Euclidean remainder are exactly representable.
    let x = Number(a), y = Number(d);
    while (y) { const remainder = x % y; x = y; y = remainder; }
    a = BigInt(x);
  } else {
    let b = d;
    while (b) { const remainder = a % b; a = b; b = remainder; }
  }
  return a === 1n ? { n, d } : { n: n / a, d: d / a };
}

export function calculate(op: Op, a: Rational, b: Rational): Rational {
  switch (op) {
    case '+': return rational(a.n * b.d + b.n * a.d, a.d * b.d);
    case '-': return rational(a.n * b.d - b.n * a.d, a.d * b.d);
    case '*': return rational(a.n * b.n, a.d * b.d);
    case '/': return rational(a.n * b.d, a.d * b.n);
  }
}

export function equal(a: Rational, b: Rational) { return a.n === b.n && a.d === b.d; }

export function cleanNumber(input: string) {
  return input.normalize('NFKC').trim().replace(/−/g, '-');
}

export function parseNumber(input: string, integersOnly = false): Rational | null {
  const s = cleanNumber(input);
  if (s.length > 256 || !(integersOnly ? /^[+-]?\d+$/ : /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/).test(s)) return null;
  const [whole, fraction = ''] = s.replace(/^[+-]/, '').split('.');
  const numerator = BigInt((whole || '0') + fraction);
  return rational(s.startsWith('-') ? -numerator : numerator, 10n ** BigInt(fraction.length));
}

export function decimalText(value: Rational): string | null {
  if (value.d === 1n) return String(value.n);
  let d = value.d;
  let twos = 0;
  let fives = 0;
  while (d % 2n === 0n) { d /= 2n; twos++; }
  while (d % 5n === 0n) { d /= 5n; fives++; }
  if (d !== 1n) return null;
  const digits = Math.max(twos, fives);
  const magnitude = value.n < 0n ? -value.n : value.n;
  const s = String(magnitude * 10n ** BigInt(digits) / value.d).padStart(digits + 1, '0');
  return (value.n < 0n ? '-' : '') + s.slice(0, -digits) + '.' + s.slice(-digits);
}
