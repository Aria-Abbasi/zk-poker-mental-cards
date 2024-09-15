/**
 * Domain constants for the SRA mental-poker protocol.
 *
 * The group is the RFC 3526 2048-bit MODP group (group 14). It is a safe prime
 * p = 2q + 1, so the multiplicative group has two prime-order subgroups: the
 * quadratic residues (order q) and {1}. Card representatives are squares, and
 * every SRA exponent is odd, so the whole protocol lives inside the order-q
 * subgroup and never leaks a small-subgroup component.
 */

export const RFC3526_GROUP14_PRIME_HEX =
  "FFFFFFFFFFFFFFFFC90FDAA22168C234C4C6628B80DC1CD129024E088A67CC74" +
  "020BBEA63B139B22514A08798E3404DDEF9519B3CD3A431B302B0A6DF25F1437" +
  "4FE1356D6D51C245E485B576625E7EC6F44C42E9A637ED6B0BFF5CB6F406B7ED" +
  "EE386BFB5A899FA5AE9F24117C4B1FE649286651ECE45B3DC2007CB8A163BF05" +
  "98DA48361C55D39A69163FA8FD24CF5F83655D23DCA3AD961C62F356208552BB" +
  "9ED529077096966D670C354E4ABC9804F1746C08CA18217C32905E462E36CE3B" +
  "E39E772C180E86039B2783A2EC07A28FB5C55DF06F4C52C9DE2BCBF695581718" +
  "3995497CEA956AE515D2261898FA051015728E5A8AACAA68FFFFFFFFFFFFFFFF";

export const P: bigint = BigInt("0x" + RFC3526_GROUP14_PRIME_HEX);
export const Q: bigint = (P - 1n) / 2n;
export const GROUP_ORDER: bigint = P - 1n;
export const GENERATOR: bigint = 2n;

export const DECK_SIZE = 52;
export const SUITS = ["s", "h", "d", "c"] as const;
export const RANK_LABELS = ["2", "3", "4", "5", "6", "7", "8", "9", "T", "J", "Q", "K", "A"] as const;

/** Exponents are 512-bit: the hard problem is discrete log in the 2048-bit group. */
export const KEY_BITS = 512;
export const SALT_BYTES = 32;
export const PRIME_TEST_ROUNDS = 32;

export const CARD_DOMAIN = "card";
export const COMMITMENT_DOMAIN = "mental-poker/commit/v1";
export const DEAL_DOMAIN = "mental-poker/deal/v1";

/** Card ids are 1-based (1..52) so a zero value can mean "no card". */
export function isValidCardId(cardId: number): boolean {
  return Number.isInteger(cardId) && cardId >= 1 && cardId <= DECK_SIZE;
}

/** 1-based card id -> "As", "Td", ... */
export function cardIdToLabel(cardId: number): string {
  if (!isValidCardId(cardId)) {
    throw new RangeError("card id outside 1..52: " + String(cardId));
  }
  const index = cardId - 1;
  const rank = RANK_LABELS[index % 13];
  const suit = SUITS[Math.floor(index / 13)];
  return rank + suit;
}
