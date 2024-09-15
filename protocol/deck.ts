import { CARD_DOMAIN, DECK_SIZE, P, SALT_BYTES, cardIdToLabel, isValidCardId } from "./constants";
import { bytesToBigInt, bytesToHex, hexToBytes, mod, randomBytes, sha256Hex } from "./bigint";
import { CheatDetectedError } from "./verify";

/**
 * R(k) = SHA-256("card:" + k + ":" + saltHex)^2 mod p.
 *
 * Squaring makes every representative a quadratic residue, so odd SRA
 * exponents keep the deck inside the prime-order subgroup of size q.
 */
export async function deriveCardRepresentative(cardId: number, salt: Uint8Array): Promise<bigint> {
  if (!isValidCardId(cardId)) {
    throw new CheatDetectedError("card_outside_deck", cardId, "card id outside 1..52");
  }
  if (salt.length !== SALT_BYTES) {
    throw new RangeError("deck salt must be " + String(SALT_BYTES) + " bytes");
  }
  const digest = await sha256Hex(CARD_DOMAIN + ":" + cardId + ":" + bytesToHex(salt));
  const hashed = BigInt("0x" + digest);
  return mod(hashed * hashed, P);
}

export async function deriveDeck(salt: Uint8Array): Promise<bigint[]> {
  const representatives: bigint[] = [];
  for (let cardId = 1; cardId <= DECK_SIZE; cardId += 1) {
    representatives.push(await deriveCardRepresentative(cardId, salt));
  }
  return representatives;
}

export function randomDeckSalt(): Uint8Array {
  return randomBytes(SALT_BYTES);
}

export function deckSaltHex(salt: Uint8Array): string {
  if (salt.length !== SALT_BYTES) {
    throw new RangeError("deck salt must be " + String(SALT_BYTES) + " bytes");
  }
  return bytesToHex(salt);
}

export function parseDeckSalt(value: string | Uint8Array): Uint8Array {
  const salt = typeof value === "string" ? hexToBytes(value) : value;
  if (salt.length !== SALT_BYTES) {
    throw new RangeError("deck salt must be " + String(SALT_BYTES) + " bytes");
  }
  return salt;
}

/** Recomputes all 52 representatives and compares them with a claimed deck. */
export async function verifyDeckAgainstSalt(representatives: bigint[], salt: Uint8Array): Promise<void> {
  if (representatives.length !== DECK_SIZE) {
    throw new CheatDetectedError("deck_permutation", representatives.length, "deck has the wrong size");
  }
  for (let cardId = 1; cardId <= DECK_SIZE; cardId += 1) {
    const expected = await deriveCardRepresentative(cardId, salt);
    if (expected !== representatives[cardId - 1]) {
      throw new CheatDetectedError(
        "substituted_ciphertext",
        cardId - 1,
        "representative for card " + cardId + " does not match the committed salt",
      );
    }
  }
}

export function cardLabel(cardId: number): string {
  return cardIdToLabel(cardId);
}

export function cardIdFromLabel(label: string): number {
  const normalized = label.trim();
  for (let cardId = 1; cardId <= DECK_SIZE; cardId += 1) {
    if (cardIdToLabel(cardId) === normalized) {
      return cardId;
    }
  }
  throw new RangeError("unknown card label: " + label);
}
