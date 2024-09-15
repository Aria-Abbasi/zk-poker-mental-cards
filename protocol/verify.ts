import { CARD_DOMAIN, DECK_SIZE, GROUP_ORDER, P, SALT_BYTES, isValidCardId } from "./constants";
import { bigIntToFixedHex, bytesToHex, mod, sha256Hex } from "./bigint";

/**
 * Machine-readable reasons a deck audit can fail. Every cheat detector in the
 * protocol raises CheatDetectedError carrying one of these tags plus the index
 * of the offending ciphertext, key or card.
 */
export type CheatReason =
  | "commitment_mismatch"
  | "substituted_ciphertext"
  | "duplicate_card"
  | "invalid_key"
  | "card_outside_deck"
  | "deck_permutation"
  | "decryption_failure";

export class CheatDetectedError extends Error {
  readonly reason: CheatReason;
  readonly index: number;

  constructor(reason: CheatReason, index: number, detail: string) {
    super(reason + " at index " + String(index) + ": " + detail);
    this.name = "CheatDetectedError";
    this.reason = reason;
    this.index = index;
    Object.setPrototypeOf(this, CheatDetectedError.prototype);
  }
}

export interface SraKeyLike {
  e: bigint;
  d: bigint;
}

export interface AuditFinding {
  reason: CheatReason;
  index: number;
  detail: string;
}

export interface AuditStep {
  id: string;
  label: string;
  ok: boolean;
  detail: string;
}

export interface ShowdownAuditInput {
  representatives: bigint[];
  commitmentA: string;
  commitmentB: string;
  commitmentMasked: string;
  listA: bigint[];
  permA: number[];
  eA: bigint;
  listB: bigint[];
  permB: number[];
  eB: bigint;
  dB: bigint;
  dA: bigint;
  stripped: bigint[];
  masked: bigint[];
  maskKeys: SraKeyLike[];
  dealt: Array<{ index: number; cardId: number }>;
  /** The public deck salt, when the caller can supply it. */
  salt?: Uint8Array;
}

export interface AuditReport {
  ok: boolean;
  steps: AuditStep[];
  findings: AuditFinding[];
  commitments: { playerA: string; playerB: string; masked: string };
  dealt: Array<{ index: number; cardId: number }>;
}

export function assertCiphertextInRange(value: bigint, index: number): void {
  if (value <= 0n || value >= P) {
    throw new CheatDetectedError(
      "substituted_ciphertext",
      index,
      "ciphertext is not an element of the multiplicative group",
    );
  }
}

/**
 * Commitments bind the exact published order: SHA-256 over the concatenation of
 * every ciphertext encoded as a fixed 256-byte big-endian integer.
 */
export async function hashCiphertexts(ciphertexts: bigint[]): Promise<string> {
  if (ciphertexts.length === 0) {
    throw new RangeError("cannot commit to an empty ciphertext list");
  }
  const payload = ciphertexts.map((value) => bigIntToFixedHex(value)).join("");
  return sha256Hex(payload);
}

export async function verifyCommitment(
  ciphertexts: bigint[],
  commitment: string,
  index = -1,
): Promise<string> {
  const actual = await hashCiphertexts(ciphertexts);
  if (actual !== commitment) {
    throw new CheatDetectedError(
      "commitment_mismatch",
      index,
      "recomputed commitment " + actual + " does not match the published commitment",
    );
  }
  return actual;
}

/** An SRA key must be odd and satisfy e * d = 1 mod (p - 1). */
export function assertKeyInvertible(key: SraKeyLike, index = -1): void {
  if (key.e <= 1n || key.e >= GROUP_ORDER) {
    throw new CheatDetectedError("invalid_key", index, "exponent outside the usable range");
  }
  if (key.e % 2n === 0n) {
    throw new CheatDetectedError("invalid_key", index, "exponent must be odd to preserve quadratic residues");
  }
  if (key.d <= 0n || mod(key.e * key.d, GROUP_ORDER) !== 1n) {
    throw new CheatDetectedError(
      "invalid_key",
      index,
      "e * d is not congruent to 1 modulo p - 1, so the key does not invert",
    );
  }
}

/** Multiset equality is the check that catches a swapped or duplicated ciphertext. */
export function assertMultisetEqual(
  expected: bigint[],
  actual: bigint[],
  reason: CheatReason,
  label: string,
): void {
  if (expected.length !== actual.length) {
    throw new CheatDetectedError(
      reason,
      Math.min(expected.length, actual.length),
      label + ": list length changed from " + String(expected.length) + " to " + String(actual.length),
    );
  }
  const counts = new Map<string, number>();
  for (const value of expected) {
    const key = value.toString(16);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  for (let index = 0; index < actual.length; index += 1) {
    const key = actual[index].toString(16);
    const remaining = counts.get(key) ?? 0;
    if (remaining === 0) {
      throw new CheatDetectedError(reason, index, label + ": value is not in the committed set");
    }
    counts.set(key, remaining - 1);
  }
  for (const [key, remaining] of counts) {
    if (remaining > 0) {
      throw new CheatDetectedError(reason, -1, label + ": committed value " + key.slice(0, 16) + "... is missing");
    }
  }
}

/** A revealed card list must be exactly the 52 card ids, each once. */
export function assertCardPermutation(cardIds: number[]): void {
  const seen = new Set<number>();
  for (let index = 0; index < cardIds.length; index += 1) {
    const cardId = cardIds[index];
    if (!isValidCardId(cardId)) {
      throw new CheatDetectedError("card_outside_deck", index, "card id " + String(cardId) + " is outside 1..52");
    }
    if (seen.has(cardId)) {
      throw new CheatDetectedError("duplicate_card", index, "card " + String(cardId) + " was revealed twice");
    }
    seen.add(cardId);
  }
  if (seen.size !== DECK_SIZE) {
    throw new CheatDetectedError("deck_permutation", -1, "revealed deck has " + String(seen.size) + " distinct cards");
  }
}

function findMismatch(expected: bigint, actual: bigint, index: number, label: string): void {
  if (expected !== actual) {
    throw new CheatDetectedError(
      "substituted_ciphertext",
      index,
      label + ": expected " + expected.toString(16).slice(0, 16) + "..., found " + actual.toString(16).slice(0, 16) + "...",
    );
  }
}

/**
 * Reconstructs the entire ciphertext chain from the revealed exponents,
 * permutations and per-card keys. Any deviation is recorded as a finding, so a
 * single red step localises the cheat without aborting the rest of the audit.
 */
export async function auditShowdown(input: ShowdownAuditInput): Promise<AuditReport> {
  const steps: AuditStep[] = [];
  const findings: AuditFinding[] = [];

  const run = async (id: string, label: string, check: () => void | Promise<void>): Promise<void> => {
    const before = findings.length;
    try {
      await check();
    } catch (error) {
      if (error instanceof CheatDetectedError) {
        findings.push({ reason: error.reason, index: error.index, detail: error.message });
      } else {
        findings.push({
          reason: "decryption_failure",
          index: -1,
          detail: error instanceof Error ? error.message : String(error),
        });
      }
    }
    const passed = findings.length === before;
    const last = findings[findings.length - 1];
    steps.push({
      id,
      label,
      ok: passed,
      detail: passed ? "verified" : last.detail,
    });
  };

  await run("commitment:player-a", "Player A shuffle commitment", async () => {
    await verifyCommitment(input.listA, input.commitmentA);
  });

  await run("commitment:player-b", "Player B shuffle commitment", async () => {
    await verifyCommitment(input.listB, input.commitmentB);
  });

  await run("commitment:masked", "Player A per-card mask commitment", async () => {
    await verifyCommitment(input.masked, input.commitmentMasked);
  });

  await run("encryption:player-a", "Player A ciphertext binds every representative", () => {
    // Without this the shuffled array could repeat a ciphertext and the composite permutation
    // check would still pass, because it only looks at the index permutations.
    if (input.permA.length !== DECK_SIZE) {
      throw new CheatDetectedError("deck_permutation", -1, "Player A permutation has the wrong length");
    }
    for (let index = 0; index < DECK_SIZE; index += 1) {
      assertCiphertextInRange(input.listA[index], index);
      const representative = input.representatives[input.permA[index]];
      const expected = modPowLocal(representative, input.eA);
      findMismatch(expected, input.listA[index], index, "Player A ciphertext");
    }
  });

  await run("deck:salt", "Representatives derive from the published salt", async () => {
    if (!input.salt) {
      return;
    }
    if (input.salt.length !== SALT_BYTES) {
      throw new CheatDetectedError("deck_permutation", -1, "deck salt has the wrong length");
    }
    for (let cardId = 1; cardId <= DECK_SIZE; cardId += 1) {
      const digest = await sha256Hex(CARD_DOMAIN + ":" + cardId + ":" + bytesToHex(input.salt));
      const hashed = BigInt("0x" + digest);
      const expected = mod(hashed * hashed, P);
      if (expected !== input.representatives[cardId - 1]) {
        throw new CheatDetectedError(
          "substituted_ciphertext",
          cardId - 1,
          "representative for card " + String(cardId) + " does not match the published salt",
        );
      }
    }
  });

  await run("encryption:player-b", "Player B double-encryption of A's deck", () => {
    if (input.permB.length !== DECK_SIZE) {
      throw new CheatDetectedError("deck_permutation", -1, "Player B permutation has the wrong length");
    }
    for (let index = 0; index < DECK_SIZE; index += 1) {
      assertCiphertextInRange(input.listB[index], index);
      const expected = modPowLocal(input.listA[input.permB[index]], input.eB);
      findMismatch(expected, input.listB[index], index, "Player B ciphertext");
    }
  });

  await run("strip:player-a", "Player A strips its outer encryption layer", () => {
    for (let index = 0; index < DECK_SIZE; index += 1) {
      const expected = modPowLocal(input.listB[index], input.dA);
      findMismatch(expected, input.stripped[index], index, "stripped ciphertext");
    }
  });

  await run("mask:player-a", "Player A applies unique per-card keys", () => {
    for (let index = 0; index < DECK_SIZE; index += 1) {
      assertKeyInvertible(input.maskKeys[index], index);
      const expected = modPowLocal(input.stripped[index], input.maskKeys[index].e);
      findMismatch(expected, input.masked[index], index, "masked ciphertext");
    }
  });

  await run("deck-permutation", "Composite shuffle is a permutation of 1..52", () => {
    if (input.permA.length !== DECK_SIZE || input.permB.length !== DECK_SIZE) {
      throw new CheatDetectedError("deck_permutation", -1, "shuffle permutation has the wrong length");
    }
    const cardIds = input.permB.map((position) => input.permA[position] + 1);
    assertCardPermutation(cardIds);
  });

  await run("key-inversion", "Player keys and per-card keys invert", () => {
    assertKeyInvertible({ e: input.eA, d: input.dA }, -1);
    assertKeyInvertible({ e: input.eB, d: input.dB }, -1);
    for (let index = 0; index < DECK_SIZE; index += 1) {
      assertKeyInvertible(input.maskKeys[index], index);
    }
  });

  await run("openings", "Every dealt card opens to its claimed representative", async () => {
    const seen = new Set<number>();
    for (const opening of input.dealt) {
      const index = opening.index;
      if (index < 0 || index >= DECK_SIZE) {
        throw new CheatDetectedError("card_outside_deck", index, "deal index outside the deck");
      }
      if (!isValidCardId(opening.cardId)) {
        throw new CheatDetectedError("card_outside_deck", index, "opened card outside 1..52");
      }
      if (seen.has(opening.cardId)) {
        throw new CheatDetectedError("duplicate_card", index, "card " + String(opening.cardId) + " opened twice");
      }
      seen.add(opening.cardId);
      assertKeyInvertible(input.maskKeys[index], index);
      const afterB = modPowLocal(input.masked[index], input.dB);
      const revealed = modPowLocal(afterB, input.maskKeys[index].d);
      const expected = input.representatives[opening.cardId - 1];
      findMismatch(expected, revealed, index, "opened representative");
    }
  });

  return {
    ok: findings.length === 0,
    steps,
    findings,
    commitments: {
      playerA: input.commitmentA,
      playerB: input.commitmentB,
      masked: input.commitmentMasked,
    },
    dealt: input.dealt.slice(),
  };
}

export function assertNoCheating(report: AuditReport): void {
  if (report.ok) {
    return;
  }
  const first = report.findings[0];
  throw new CheatDetectedError(first.reason, first.index, first.detail);
}

function modPowLocal(base: bigint, exponent: bigint): bigint {
  if (exponent < 0n) {
    throw new RangeError("negative exponent in audit");
  }
  let result = 1n;
  let b = mod(base, P);
  let exp = exponent;
  while (exp > 0n) {
    if (exp & 1n) {
      result = (result * b) % P;
    }
    b = (b * b) % P;
    exp >>= 1n;
  }
  return result;
}

function modInverseLocal(value: bigint): bigint {
  let oldR = mod(value, P - 1n);
  let r = P - 1n;
  let oldS = 1n;
  let s = 0n;
  while (r !== 0n) {
    const quotient = oldR / r;
    [oldR, r] = [r, oldR - quotient * r];
    [oldS, s] = [s, oldS - quotient * s];
  }
  if (oldR !== 1n) {
    throw new CheatDetectedError("invalid_key", -1, "key exponent is not invertible");
  }
  return mod(oldS, P - 1n);
}
