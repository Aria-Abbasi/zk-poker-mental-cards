import { describe, expect, it } from "vitest";
import { P } from "../../protocol/constants";
import { mod } from "../../protocol/bigint";
import { randomDeckSalt } from "../../protocol/deck";
import { CheatDetectedError, assertNoCheating, hashCiphertexts } from "../../protocol/verify";
import { MentalPokerDeck } from "../../protocol/sra_mental_poker";

async function committedDeck(): Promise<MentalPokerDeck> {
  const deck = await MentalPokerDeck.create({ salt: randomDeckSalt() });
  await deck.commitShuffleA();
  await deck.verifyAndShuffleB();
  await deck.stripAndMaskA();
  return deck;
}

describe("cheat detection", () => {
  it("catches a reordered deck and a substituted B ciphertext", async () => {
    const tampered = await MentalPokerDeck.create({ salt: randomDeckSalt() });
    await tampered.commitShuffleA();
    tampered.listA[3] = mod(tampered.listA[3] * 2n, P);
    await expect(tampered.verifyAndShuffleB()).rejects.toMatchObject({
      reason: "commitment_mismatch",
      index: -1,
    });

    const deck = await committedDeck();
    await deck.open(0);
    deck.listB[5] = mod(deck.listB[5] * 3n, P);
    deck.commitmentB = await hashCiphertexts(deck.listB);
    const reveal = await deck.reveal();
    const report = await deck.audit(reveal);
    expect(report.ok).toBe(false);
    expect(report.findings[0].reason).toBe("substituted_ciphertext");
    expect(report.findings[0].index).toBe(5);
    expect(() => assertNoCheating(report)).toThrow(CheatDetectedError);
  }, 120000);

  it("catches duplicates, non-inverting keys and cards outside the deck", async () => {
    const duplicate = await committedDeck();
    duplicate.masked[10] = duplicate.masked[11];
    duplicate.maskKeys[10] = { e: duplicate.maskKeys[11].e, d: duplicate.maskKeys[11].d };
    duplicate.commitmentMasked = await hashCiphertexts(duplicate.masked);
    await duplicate.open(11);
    await expect(duplicate.open(10)).rejects.toMatchObject({
      reason: "duplicate_card",
      index: 10,
    });

    const badKey = await committedDeck();
    badKey.maskKeys[3] = { e: 5n, d: 5n };
    await badKey.partialOpenByB(3);
    await expect(badKey.openAsA(3)).rejects.toMatchObject({ reason: "invalid_key", index: 3 });

    const outside = await committedDeck();
    outside.masked[7] = mod(outside.masked[7] * 2n, P);
    outside.commitmentMasked = await hashCiphertexts(outside.masked);
    await expect(outside.open(7)).rejects.toMatchObject({
      reason: "card_outside_deck",
      index: 7,
    });
  }, 120000);
});
