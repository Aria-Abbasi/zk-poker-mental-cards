import { describe, expect, it } from "vitest";
import { GROUP_ORDER, P, Q } from "../../protocol/constants";
import { isProbablePrime, modInverse, modPow } from "../../protocol/bigint";
import { encryptWithKey, generateKeyPair, sraRoundTrip } from "../../protocol/sra";
import { deriveDeck, randomDeckSalt } from "../../protocol/deck";

describe("SRA over the RFC 3526 group 14 prime", () => {
  it("proves the modulus is a safe prime and exponentiation is correct", async () => {
    expect(P.toString(2).length).toBe(2048);
    expect(2n * Q + 1n).toBe(P);
    expect(isProbablePrime(P, 8)).toBe(true);
    expect(isProbablePrime(Q, 8)).toBe(true);

    const base = 0x9e3779b97f4a7c15n;
    const exponent = 65537n;
    let reference = 1n;
    for (let i = 0; i < 65537; i += 1) {
      reference = (reference * base) % P;
    }
    expect(modPow(base, exponent, P)).toBe(reference);
    expect(modPow(base, 0n, P)).toBe(1n);
    expect((base * modInverse(base, P)) % P).toBe(1n);
    expect(modPow(base, GROUP_ORDER, P)).toBe(1n);
  }, 60000);

  it("stays commutative and decryptable across 200 random card messages", async () => {
    const salt = randomDeckSalt();
    const representatives = await deriveDeck(salt);
    const a = generateKeyPair();
    const b = generateKeyPair();
    for (let i = 0; i < 200; i += 1) {
      const message = representatives[i % representatives.length];
      const encryptedByA = encryptWithKey(message, a);
      const encryptedByBFirst = encryptWithKey(message, b);
      const aThenB = encryptWithKey(encryptedByA, b);
      const bThenA = encryptWithKey(encryptedByBFirst, a);
      expect(aThenB).toBe(bThenA);
      expect(sraRoundTrip(message, a, b)).toBe(message);
      expect(encryptedByA).not.toBe(message);
    }
  }, 120000);
});
