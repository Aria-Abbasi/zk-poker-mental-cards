import { GROUP_ORDER, KEY_BITS, P, Q } from "./constants";
import { gcd, mod, modInverse, modPow, randomBigInt } from "./bigint";
import { assertKeyInvertible, CheatDetectedError, type SraKeyLike } from "./verify";

export interface SraKey extends SraKeyLike {
  e: bigint;
  d: bigint;
}

/** Builds a key pair from a raw exponent, validating oddness and invertibility. */
export function keyFromExponent(exponent: bigint): SraKey {
  if (exponent <= 1n || exponent >= GROUP_ORDER) {
    throw new RangeError("exponent must be in (1, p - 1)");
  }
  if (exponent % 2n === 0n) {
    throw new RangeError("exponent must be odd so encryption preserves quadratic residues");
  }
  if (gcd(exponent, GROUP_ORDER) !== 1n) {
    throw new RangeError("exponent must be coprime with p - 1");
  }
  return { e: exponent, d: modInverse(exponent, GROUP_ORDER) };
}

/** Draws a random 512-bit odd exponent coprime with p - 1. */
export function generateKeyPair(): SraKey {
  for (;;) {
    const candidate = randomBigInt(KEY_BITS) | 1n;
    if (candidate > 1n && gcd(candidate, GROUP_ORDER) === 1n) {
      return { e: candidate, d: modInverse(candidate, GROUP_ORDER) };
    }
  }
}

export function isQuadraticResidue(value: bigint): boolean {
  const reduced = mod(value, P);
  if (reduced === 0n) {
    return false;
  }
  return modPow(reduced, Q, P) === 1n;
}

export function encryptWithKey(value: bigint, key: SraKeyLike): bigint {
  assertKeyInvertible(key);
  if (value <= 0n || value >= P) {
    throw new CheatDetectedError("substituted_ciphertext", -1, "plaintext outside the group");
  }
  return modPow(value, key.e, P);
}

export function decryptWithKey(ciphertext: bigint, key: SraKeyLike): bigint {
  assertKeyInvertible(key);
  if (ciphertext <= 0n || ciphertext >= P) {
    throw new CheatDetectedError("substituted_ciphertext", -1, "ciphertext outside the group");
  }
  return modPow(ciphertext, key.d, P);
}

export function encryptDeckWithKey(deck: bigint[], key: SraKeyLike): bigint[] {
  return deck.map((value) => encryptWithKey(value, key));
}

export function decryptDeckWithKey(deck: bigint[], key: SraKeyLike): bigint[] {
  return deck.map((value) => decryptWithKey(value, key));
}

/** Commutativity witness used by the test-suite and the audit drawer. */
export function sraRoundTrip(message: bigint, a: SraKey, b: SraKey): bigint {
  const once = modPow(modPow(message, a.e, P), b.e, P);
  const twice = modPow(modPow(message, b.e, P), a.e, P);
  if (once !== twice) {
    throw new CheatDetectedError("decryption_failure", -1, "SRA encryption is not commutative");
  }
  return modPow(modPow(once, a.d, P), b.d, P);
}
