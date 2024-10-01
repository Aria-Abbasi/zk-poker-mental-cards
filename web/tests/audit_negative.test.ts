import { describe, expect, it } from "vitest";

import { MentalPokerDeck } from "../../protocol/sra_mental_poker";
import { randomDeckSalt } from "../../protocol/deck";
import { P } from "../../protocol/constants";

async function dealtDeck() {
  const deck = await MentalPokerDeck.create({ salt: randomDeckSalt() });
  await deck.commitShuffleA();
  await deck.verifyAndShuffleB();
  await deck.stripAndMaskA();
  for (const index of [0, 1, 2, 3, 4]) {
    await deck.open(index);
  }
  return deck;
}

describe("audit negative paths", () => {
  it("flags a per-card decryption key that does not invert", async () => {
    const deck = await dealtDeck();
    const reveal = await deck.reveal();
    const keys = reveal.maskKeys.map((key, index) =>
      index === 0 ? { e: key.e, d: 3n } : { e: key.e, d: key.d },
    );
    const report = await deck.audit({ ...reveal, maskKeys: keys });
    expect(report.ok).toBe(false);
    expect(report.steps.find((step) => step.id === "key-inversion")?.ok).toBe(false);
  });

  it("flags a ciphertext outside the group", async () => {
    const deck = await dealtDeck();
    const reveal = await deck.reveal();
    const listB = reveal.listB.slice();
    listB[2] = P;
    const report = await deck.audit({ ...reveal, listB });
    expect(report.ok).toBe(false);
    expect(report.findings.some((finding) => finding.reason === "substituted_ciphertext")).toBe(true);
  });

  it("flags a permutation that is not a bijection", async () => {
    const deck = await dealtDeck();
    const reveal = await deck.reveal();
    const permA = reveal.permA.slice();
    permA[3] = permA[4];
    const report = await deck.audit({ ...reveal, permA });
    expect(report.ok).toBe(false);
    expect(report.steps.find((step) => step.id === "deck-permutation")?.ok).toBe(false);
  });

  it("reports every audit step in order", async () => {
    const deck = await dealtDeck();
    const report = await deck.audit(await deck.reveal());
    expect(report.steps.map((step) => step.id)).toEqual([
      "commitment:player-a",
      "commitment:player-b",
      "commitment:masked",
      "encryption:player-a",
      "deck:salt",
      "encryption:player-b",
      "strip:player-a",
      "mask:player-a",
      "deck-permutation",
      "key-inversion",
      "openings",
    ]);
  });

  it("refuses to open the same index twice", async () => {
    const deck = await dealtDeck();
    await expect(deck.open(0)).rejects.toThrow();
  });

  it("refuses to reveal before any card is dealt", async () => {
    const deck = await MentalPokerDeck.create({ salt: randomDeckSalt() });
    await expect(deck.reveal()).rejects.toThrow();
  });

  it("derives different representatives for a different salt", async () => {
    const first = await MentalPokerDeck.create({ salt: randomDeckSalt() });
    const second = await MentalPokerDeck.create({ salt: randomDeckSalt() });
    expect(first.representatives).not.toEqual(second.representatives);
    expect(first.representatives).toHaveLength(52);
  });
});
