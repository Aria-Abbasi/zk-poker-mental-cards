import { describe, expect, it } from "vitest";

import { MentalPokerDeck } from "../../protocol/sra_mental_poker";
import { randomDeckSalt } from "../../protocol/deck";
import { cardIdToLabel } from "../../protocol/constants";

async function showdown() {
  const salt = randomDeckSalt();
  const deck = await MentalPokerDeck.create({ salt });
  await deck.commitShuffleA();
  await deck.verifyAndShuffleB();
  await deck.stripAndMaskA();
  for (const index of [0, 1, 2, 3, 4, 5, 6, 7, 8]) {
    await deck.open(index);
  }
  const reveal = await deck.reveal();
  return { deck, reveal, salt };
}

describe("showdown audit integrity", () => {
  it("rejects a deck whose ciphertext array repeats an entry", async () => {
    const { deck, reveal } = await showdown();
    const tampered = { ...reveal, listA: [...reveal.listA] };
    tampered.listA[5] = tampered.listA[9];
    const report = await deck.audit(tampered);
    expect(report.ok).toBe(false);
    expect(report.findings.some((finding) => finding.reason === "substituted_ciphertext")).toBe(true);
  });

  it("rejects representatives that do not match the published salt", async () => {
    const { deck, reveal } = await showdown();
    const foreign = await MentalPokerDeck.create({ salt: randomDeckSalt() });
    const tampered = { ...reveal, representatives: foreign.representatives };
    const report = await deck.audit(tampered);
    expect(report.ok).toBe(false);
    expect(report.steps.find((step) => step.id === "deck:salt")?.ok).toBe(false);
  });

  it("still opens the dealt cards to real labels", async () => {
    const { deck, reveal } = await showdown();
    const report = await deck.audit(reveal);
    expect(report.ok).toBe(true);
    for (const dealt of report.dealt) {
      expect(cardIdToLabel(dealt.cardId)).toMatch(/^[2-9TJQKA][shdc]$/);
    }
  });
});
