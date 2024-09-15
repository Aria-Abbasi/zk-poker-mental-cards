import { DECK_SIZE, P, cardIdToLabel } from "./constants";
import { randomBelow } from "./bigint";
import { deckSaltHex, deriveDeck, randomDeckSalt } from "./deck";
import { generateKeyPair, type SraKey } from "./sra";
import { modPow } from "./bigint";
import {
  CheatDetectedError,
  assertKeyInvertible,
  auditShowdown,
  hashCiphertexts,
  verifyCommitment,
  type AuditReport,
} from "./verify";

export type DeckPhase =
  | "initialised"
  | "a-committed"
  | "b-committed"
  | "a-masked"
  | "dealt"
  | "revealed";

export interface DeckOptions {
  salt?: Uint8Array;
  aKey?: SraKey;
  bKey?: SraKey;
  representatives?: bigint[];
  randomInt?: (bound: bigint) => bigint;
}

export interface DealOpening {
  index: number;
  cardId: number;
  label: string;
}

export interface DeckReveal {
  saltHex: string;
  commitmentA: string;
  commitmentB: string;
  commitmentMasked: string;
  listA: bigint[];
  permA: number[];
  eA: bigint;
  dA: bigint;
  listB: bigint[];
  permB: number[];
  eB: bigint;
  dB: bigint;
  stripped: bigint[];
  masked: bigint[];
  maskKeys: SraKey[];
  dealt: DealOpening[];
  /** Optional: the representatives the revealing peer claims, checked against the salt. */
  representatives?: bigint[];
}

/** Fisher-Yates over a copy, recording where every element came from. */
export function shuffleWithPermutation<T>(
  values: T[],
  randomInt: (bound: bigint) => bigint = randomBelow,
): { items: T[]; permutation: number[] } {
  const items = values.slice();
  const permutation = items.map((_, index) => index);
  for (let i = items.length - 1; i > 0; i -= 1) {
    const j = Number(randomInt(BigInt(i + 1)));
    if (!Number.isInteger(j) || j < 0 || j > i) {
      throw new RangeError("random source returned an index outside the shuffle range");
    }
    [items[i], items[j]] = [items[j], items[i]];
    [permutation[i], permutation[j]] = [permutation[j], permutation[i]];
  }
  return { items, permutation };
}

/**
 * Five-phase commutative SRA deck for heads-up play.
 *
 * The class holds both players' secrets because it is the reference engine used
 * by the tests and by the local practice table. On the wire only the published
 * commitments, ciphertexts and per-card openings would be exchanged.
 */
export class MentalPokerDeck {
  readonly salt: Uint8Array;
  readonly saltHex: string;
  readonly representatives: bigint[];
  readonly aKey: SraKey;
  readonly bKey: SraKey;

  listA: bigint[] = [];
  permA: number[] = [];
  commitmentA = "";
  listB: bigint[] = [];
  permB: number[] = [];
  commitmentB = "";
  stripped: bigint[] = [];
  masked: bigint[] = [];
  maskKeys: SraKey[] = [];
  commitmentMasked = "";
  phase: DeckPhase = "initialised";

  private readonly randomInt: (bound: bigint) => bigint;
  private readonly dealt = new Map<number, number>();
  private readonly partials = new Map<number, bigint>();
  private readonly representativeIndex = new Map<string, number>();

  private constructor(
    salt: Uint8Array,
    representatives: bigint[],
    aKey: SraKey,
    bKey: SraKey,
    randomInt: (bound: bigint) => bigint,
  ) {
    this.salt = salt;
    this.saltHex = deckSaltHex(salt);
    this.representatives = representatives;
    this.aKey = aKey;
    this.bKey = bKey;
    this.randomInt = randomInt;
    representatives.forEach((value, index) => {
      this.representativeIndex.set(value.toString(16), index + 1);
    });
  }

  static async create(options: DeckOptions = {}): Promise<MentalPokerDeck> {
    const salt = options.salt ?? randomDeckSalt();
    const representatives = options.representatives ?? (await deriveDeck(salt));
    if (representatives.length !== DECK_SIZE) {
      throw new RangeError("a deck must contain exactly 52 representatives");
    }
    return new MentalPokerDeck(
      salt,
      representatives,
      options.aKey ?? generateKeyPair(),
      options.bKey ?? generateKeyPair(),
      options.randomInt ?? randomBelow,
    );
  }

  get dealtCards(): DealOpening[] {
    return [...this.dealt.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([index, cardId]) => ({ index, cardId, label: cardIdToLabel(cardId) }));
  }

  /** Phase 2: Player A encrypts, shuffles and commits. */
  async commitShuffleA(): Promise<{ commitment: string; ciphertexts: bigint[] }> {
    if (this.phase !== "initialised") {
      throw new Error("Player A already committed a shuffle");
    }
    const encrypted = this.representatives.map((value) => modPow(value, this.aKey.e, P));
    const { items, permutation } = shuffleWithPermutation(encrypted, this.randomInt);
    this.listA = items;
    this.permA = permutation;
    this.commitmentA = await hashCiphertexts(items);
    this.phase = "a-committed";
    return { commitment: this.commitmentA, ciphertexts: items.slice() };
  }

  /** Phase 3: Player B checks A's commitment, double-encrypts and reshuffles. */
  async verifyAndShuffleB(): Promise<{ commitment: string; ciphertexts: bigint[] }> {
    if (this.phase !== "a-committed") {
      throw new Error("Player A must publish a committed shuffle first");
    }
    await verifyCommitment(this.listA, this.commitmentA);
    const encrypted = this.listA.map((value) => modPow(value, this.bKey.e, P));
    const { items, permutation } = shuffleWithPermutation(encrypted, this.randomInt);
    this.listB = items;
    this.permB = permutation;
    this.commitmentB = await hashCiphertexts(items);
    this.phase = "b-committed";
    return { commitment: this.commitmentB, ciphertexts: items.slice() };
  }

  /** Phase 4: Player A strips its layer and re-masks every card individually. */
  async stripAndMaskA(): Promise<{ commitment: string }> {
    if (this.phase !== "b-committed") {
      throw new Error("Player B must publish a committed shuffle first");
    }
    await verifyCommitment(this.listB, this.commitmentB);
    this.stripped = this.listB.map((value) => modPow(value, this.aKey.d, P));
    this.maskKeys = this.stripped.map(() => generateKeyPair());
    this.masked = this.stripped.map((value, index) => modPow(value, this.maskKeys[index].e, P));
    this.commitmentMasked = await hashCiphertexts(this.masked);
    this.phase = "a-masked";
    return { commitment: this.commitmentMasked };
  }

  /** Phase 5a: Player B removes its encryption layer from one card. */
  async partialOpenByB(index: number): Promise<bigint> {
    this.requireMasked();
    this.assertIndex(index);
    if (this.partials.has(index)) {
      throw new Error("card " + String(index) + " is already partially open");
    }
    const partial = modPow(this.masked[index], this.bKey.d, P);
    this.partials.set(index, partial);
    return partial;
  }

  /** Phase 5b: Player A removes the per-card key, revealing the card. */
  async openAsA(index: number): Promise<number> {
    this.requireMasked();
    this.assertIndex(index);
    if (this.dealt.has(index)) {
      throw new Error("card " + String(index) + " is already open");
    }
    const partial = this.partials.get(index);
    if (partial === undefined) {
      throw new Error("Player B must open card " + String(index) + " first");
    }
    const maskKey = this.maskKeys[index];
    assertKeyInvertible(maskKey, index);
    const revealed = modPow(partial, maskKey.d, P);
    const cardId = this.representativeIndex.get(revealed.toString(16));
    if (cardId === undefined) {
      throw new CheatDetectedError(
        "card_outside_deck",
        index,
        "opened value is not one of the 52 committed representatives",
      );
    }
    for (const [openedIndex, openedCard] of this.dealt) {
      if (openedCard === cardId && openedIndex !== index) {
        throw new CheatDetectedError(
          "duplicate_card",
          index,
          "card " + String(cardId) + " was already opened at index " + String(openedIndex),
        );
      }
    }
    this.dealt.set(index, cardId);
    this.phase = "dealt";
    return cardId;
  }

  async open(index: number): Promise<number> {
    await this.partialOpenByB(index);
    return this.openAsA(index);
  }

  /** Publishes every secret needed to reconstruct the deck after the hand. */
  async reveal(): Promise<DeckReveal> {
    if (this.phase !== "dealt" && this.phase !== "revealed") {
      throw new Error("the deck can only be revealed after cards have been dealt");
    }
    this.phase = "revealed";
    return {
      saltHex: this.saltHex,
      commitmentA: this.commitmentA,
      commitmentB: this.commitmentB,
      commitmentMasked: this.commitmentMasked,
      listA: this.listA.slice(),
      permA: this.permA.slice(),
      eA: this.aKey.e,
      dA: this.aKey.d,
      listB: this.listB.slice(),
      permB: this.permB.slice(),
      eB: this.bKey.e,
      dB: this.bKey.d,
      stripped: this.stripped.slice(),
      masked: this.masked.slice(),
      maskKeys: this.maskKeys.map((key) => ({ e: key.e, d: key.d })),
      dealt: this.dealtCards,
      representatives: this.representatives.slice(),
    };
  }

  async audit(reveal?: DeckReveal): Promise<AuditReport> {
    const published = reveal ?? (await this.reveal());
    return auditShowdown({
      representatives: published.representatives ?? this.representatives,
      commitmentA: published.commitmentA,
      commitmentB: published.commitmentB,
      commitmentMasked: published.commitmentMasked,
      listA: published.listA,
      permA: published.permA,
      eA: published.eA,
      listB: published.listB,
      permB: published.permB,
      eB: published.eB,
      dA: published.dA,
      dB: published.dB,
      stripped: published.stripped,
      masked: published.masked,
      maskKeys: published.maskKeys,
      dealt: published.dealt,
      // The salt is public and lets the audit recompute every representative instead of trusting
      // the deck's own array.
      salt: this.salt,
    });
  }

  /** Card id sitting at a given final index, derivable once B has committed. */
  cardAt(index: number): number {
    if (this.permB.length !== DECK_SIZE) {
      throw new Error("Player B has not committed a shuffle yet");
    }
    return this.permA[this.permB[index]] + 1;
  }

  private requireMasked(): void {
    if (this.phase !== "a-masked" && this.phase !== "dealt" && this.phase !== "revealed") {
      throw new Error("the deck must be masked before dealing");
    }
  }

  private assertIndex(index: number): void {
    if (!Number.isInteger(index) || index < 0 || index >= DECK_SIZE) {
      throw new CheatDetectedError("card_outside_deck", index, "deal index outside 0..51");
    }
  }
}
