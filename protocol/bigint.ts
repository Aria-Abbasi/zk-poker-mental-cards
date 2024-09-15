import { KEY_BITS, PRIME_TEST_ROUNDS } from "./constants";

/** Modular reduction that always returns a value in [0, modulus). */
export function mod(value: bigint, modulus: bigint): bigint {
  if (modulus <= 0n) {
    throw new RangeError("modulus must be positive");
  }
  const reduced = value % modulus;
  return reduced < 0n ? reduced + modulus : reduced;
}

export function abs(value: bigint): bigint {
  return value < 0n ? -value : value;
}

export function gcd(a: bigint, b: bigint): bigint {
  let x = abs(a);
  let y = abs(b);
  while (y !== 0n) {
    const next = x % y;
    x = y;
    y = next;
  }
  return x;
}

export interface ExtendedGcd {
  g: bigint;
  x: bigint;
  y: bigint;
}

/** Extended Euclid: returns g = gcd(a, b) and x, y with a*x + b*y = g. */
export function egcd(a: bigint, b: bigint): ExtendedGcd {
  let oldR = abs(a);
  let r = abs(b);
  let oldS = 1n;
  let s = 0n;
  let oldT = 0n;
  let t = 1n;
  const aNegative = a < 0n;
  const bNegative = b < 0n;
  while (r !== 0n) {
    const quotient = oldR / r;
    [oldR, r] = [r, oldR - quotient * r];
    [oldS, s] = [s, oldS - quotient * s];
    [oldT, t] = [t, oldT - quotient * t];
  }
  return {
    g: oldR,
    x: aNegative ? -oldS : oldS,
    y: bNegative ? -oldT : oldT,
  };
}

/** Modular inverse, raising when the value is not invertible. */
export function modInverse(value: bigint, modulus: bigint): bigint {
  const reduced = mod(value, modulus);
  if (reduced === 0n) {
    throw new RangeError("0 has no modular inverse");
  }
  const { g, x } = egcd(reduced, modulus);
  if (g !== 1n) {
    throw new RangeError("value is not invertible modulo " + modulus.toString(16));
  }
  return mod(x, modulus);
}

/**
 * Sliding-window modular exponentiation with a 4-bit window.
 *
 * The exponent is scanned from the most significant bit down. Each window is
 * expanded to its odd representative, so only the 2^(w-1) odd powers of the
 * base need to be precomputed.
 */
export function modPow(base: bigint, exponent: bigint, modulus: bigint): bigint {
  if (modulus <= 0n) {
    throw new RangeError("modulus must be positive");
  }
  if (modulus === 1n) {
    return 0n;
  }
  if (exponent < 0n) {
    return modPow(modInverse(base, modulus), -exponent, modulus);
  }
  const b = mod(base, modulus);
  if (exponent === 0n) {
    return 1n;
  }
  const windowSize = 4;
  const tableSize = 1 << (windowSize - 1);
  const baseSquared = (b * b) % modulus;
  const oddPowers: bigint[] = new Array(tableSize);
  oddPowers[0] = b;
  for (let i = 1; i < tableSize; i += 1) {
    oddPowers[i] = (oddPowers[i - 1] * baseSquared) % modulus;
  }
  const bits = exponent.toString(2);
  let result = 1n;
  let position = 0;
  while (position < bits.length) {
    if (bits[position] === "0") {
      result = (result * result) % modulus;
      position += 1;
      continue;
    }
    let windowEnd = Math.min(position + windowSize, bits.length);
    while (bits[windowEnd - 1] === "0") {
      windowEnd -= 1;
    }
    const windowValue = Number.parseInt(bits.slice(position, windowEnd), 2);
    for (let i = 0; i < windowEnd - position; i += 1) {
      result = (result * result) % modulus;
    }
    result = (result * oddPowers[(windowValue - 1) >> 1]) % modulus;
    position = windowEnd;
  }
  return result;
}

/** Cryptographically secure random bytes (browser and Node both expose webcrypto). */
export function randomBytes(length: number): Uint8Array {
  if (!Number.isInteger(length) || length <= 0) {
    throw new RangeError("length must be a positive integer");
  }
  const bytes = new Uint8Array(length);
  globalThis.crypto.getRandomValues(bytes);
  return bytes;
}

export function bytesToBigInt(bytes: Uint8Array): bigint {
  let value = 0n;
  for (const byte of bytes) {
    value = (value << 8n) | BigInt(byte);
  }
  return value;
}

export function bigIntToBytes(value: bigint, length: number): Uint8Array {
  if (value < 0n) {
    throw new RangeError("cannot encode a negative integer");
  }
  const out = new Uint8Array(length);
  let remaining = value;
  for (let i = length - 1; i >= 0; i -= 1) {
    out[i] = Number(remaining & 0xffn);
    remaining >>= 8n;
  }
  if (remaining !== 0n) {
    throw new RangeError("integer does not fit in " + String(length) + " bytes");
  }
  return out;
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (const byte of bytes) {
    out += byte.toString(16).padStart(2, "0");
  }
  return out;
}

export function hexToBytes(hex: string): Uint8Array {
  const clean = hex.startsWith("0x") ? hex.slice(2) : hex;
  if (clean.length % 2 !== 0 || /[^0-9a-fA-F]/.test(clean)) {
    throw new RangeError("invalid hex string");
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

/** Fixed-width (256 byte) hex encoding used for commitments and ciphertext lists. */
export function bigIntToFixedHex(value: bigint, bytes = 256): string {
  return bytesToHex(bigIntToBytes(value, bytes));
}

/** Uniform random integer in [0, 2^bits). */
export function randomBigInt(bits: number): bigint {
  if (!Number.isInteger(bits) || bits <= 0) {
    throw new RangeError("bits must be a positive integer");
  }
  const byteLength = Math.ceil(bits / 8);
  const excessBits = byteLength * 8 - bits;
  const bytes = randomBytes(byteLength);
  if (excessBits > 0) {
    bytes[0] &= 0xff >> excessBits;
  }
  return bytesToBigInt(bytes);
}

/** Uniform random integer in [0, bound) using rejection sampling. */
export function randomBelow(bound: bigint): bigint {
  if (bound <= 0n) {
    throw new RangeError("bound must be positive");
  }
  if (bound === 1n) {
    return 0n;
  }
  const bits = bound.toString(2).length;
  for (;;) {
    const candidate = randomBigInt(bits);
    if (candidate < bound) {
      return candidate;
    }
  }
}

/** Deterministic Miller-Rabin primality test with random witnesses. */
export function isProbablePrime(n: bigint, rounds = PRIME_TEST_ROUNDS): boolean {
  if (n < 2n) {
    return false;
  }
  const smallPrimes = [2n, 3n, 5n, 7n, 11n, 13n, 17n, 19n, 23n, 29n, 31n, 37n];
  for (const prime of smallPrimes) {
    if (n === prime) {
      return true;
    }
    if (n % prime === 0n) {
      return false;
    }
  }
  let d = n - 1n;
  let s = 0;
  while (d % 2n === 0n) {
    d /= 2n;
    s += 1;
  }
  for (let round = 0; round < rounds; round += 1) {
    const witness = 2n + randomBelow(n - 3n);
    let x = modPow(witness, d, n);
    if (x === 1n || x === n - 1n) {
      continue;
    }
    let composite = true;
    for (let r = 1; r < s; r += 1) {
      x = (x * x) % n;
      if (x === n - 1n) {
        composite = false;
        break;
      }
    }
    if (composite) {
      return false;
    }
  }
  return true;
}

export async function sha256Hex(input: string | Uint8Array): Promise<string> {
  const data = typeof input === "string" ? new TextEncoder().encode(input) : input;
  const buffer = new ArrayBuffer(data.byteLength);
  new Uint8Array(buffer).set(data);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", buffer);
  return bytesToHex(new Uint8Array(digest));
}
