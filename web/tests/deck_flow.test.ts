import { describe, expect, it } from "vitest";
import { DECK_SIZE, P } from "../../protocol/constants";
import { mod } from "../../protocol/bigint";
import { cardLabel, deriveDeck, randomDeckSalt } from "../../protocol/deck";
import { hashCiphertexts, verifyCommitment } from "../../protocol/verify";
import { MentalPokerDeck } from "../../protocol/sra_mental_poker";

describe("five-phase deck flow", () => {
  it("shuffles, deals 2+2+5 and passes a full showdown audit", async () => {
    const salt = randomDeckSalt();
    const deck = await MentalPokerDeck.create({ salt });
    expect(deck.representatives).toHaveLength(DECK_SIZE);
    expect(new Set(deck.representatives.map((value) => value.toString(16))).size).toBe(DECK_SIZE);

    const { commitment: commitmentA } = await deck.commitShuffleA();
    expect(commitmentA).toBe(await hashCiphertexts(deck.listA));
    const { commitment: commitmentB } = await deck.verifyAndShuffleB();
    expect(commitmentB).toBe(await hashCiphertexts(deck.listB));
    const { commitment: commitmentMasked } = await deck.stripAndMaskA();
    expect(commitmentMasked).toBe(await hashCiphertexts(deck.masked));

    const dealIndexes = [0, 1, 2, 3, 4, 5, 6, 7, 8];
    const opened: number[] = [];
    for (const index of dealIndexes) {
      const cardId = await deck.open(index);
      expect(cardId).toBeGreaterThanOrEqual(1);
      expect(cardId).toBeLessThanOrEqual(DECK_SIZE);
      opened.push(cardId);
    }
    expect(new Set(opened).size).toBe(dealIndexes.length);

    const reveal = await deck.reveal();
    const report = await deck.audit(reveal);
    expect(report.findings).toEqual([]);
    expect(report.ok).toBe(true);
    expect(report.steps).toHaveLength(11);
    expect(report.steps.map((step) => step.id)).toContain("encryption:player-a");
    expect(report.steps.map((step) => step.id)).toContain("deck:salt");
    expect(report.steps.every((step) => step.ok)).toBe(true);
    expect(report.dealt).toHaveLength(9);
    expect(cardLabel(report.dealt[0].cardId)).toMatch(/^[2-9TJQKA][shdc]$/);

    const rebuilt = await deriveDeck(salt);
    expect(rebuilt).toEqual(deck.representatives);
    expect(reveal.listA[reveal.permA.indexOf(0)]).toBeDefined();
    expect(mod(reveal.masked[3] * reveal.masked[4], P)).not.toBe(0n);
  }, 120000);

  it("binds the exact order and rejects a reordered ciphertext list", async () => {
    const deck = await MentalPokerDeck.create({ salt: randomDeckSalt() });
    const { commitment } = await deck.commitShuffleA();
    await verifyCommitment(deck.listA, commitment);

    const reordered = deck.listA.slice();
    [reordered[0], reordered[1]] = [reordered[1], reordered[0]];
    await expect(verifyCommitment(reordered, commitment)).rejects.toMatchObject({
      name: "CheatDetectedError",
      reason: "commitment_mismatch",
    });
    expect(await hashCiphertexts(reordered)).not.toBe(commitment);
    expect(await hashCiphertexts(deck.listA)).toBe(commitment);
  }, 60000);
});
