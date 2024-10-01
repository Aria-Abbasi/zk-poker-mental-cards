import { describe, expect, it } from "vitest";
import {
  Table,
  type Card,
  compareHands,
  createStandardDeck,
  evaluateHand,
  type HandCategory,
} from "../../protocol/table";

function cards(...labels: string[]): Card[] {
  const suits = { s: "s", h: "h", d: "d", c: "c" } as const;
  return labels.map((label) => {
    const rankChar = label.slice(0, -1);
    const suit = label.slice(-1) as keyof typeof suits;
    const map: Record<string, number> = {
      "2": 2, "3": 3, "4": 4, "5": 5, "6": 6, "7": 7, "8": 8, "9": 9,
      T: 10, J: 11, Q: 12, K: 13, A: 14,
    };
    if (!(rankChar in map) || !(suit in suits)) {
      throw new Error("bad test card " + label);
    }
    return { rank: map[rankChar], suit };
  });
}

describe("heads-up Texas Hold'em", () => {
  it("ranks ten known hands correctly, including the wheel", () => {
    const cases: Array<[string[], HandCategory, number[]]> = [
      [["As", "Ks", "Qs", "Js", "Ts", "2d", "3c"], "straight-flush", [14]],
      [["As", "2s", "3s", "4s", "5s", "9d", "Kc"], "straight-flush", [5]],
      [["Ah", "Ad", "Ac", "As", "Kd", "2c", "3h"], "quads", [14, 13]],
      [["Kh", "Kd", "Kc", "9s", "9h", "2d", "3c"], "full-house", [13, 9]],
      [["Ah", "Jh", "8h", "4h", "2h", "Kd", "Qc"], "flush", [14, 11, 8, 4, 2]],
      [["Ah", "2d", "3c", "4s", "5h", "9d", "Kc"], "straight", [5]],
      [["Qh", "Qd", "Qc", "7s", "4d", "2c", "9h"], "trips", [12, 9, 7]],
      [["Js", "Jd", "8h", "8c", "3d", "Qh", "2s"], "two-pair", [11, 8, 12]],
      [["Ts", "Td", "9h", "5c", "3d", "2h", "7s"], "pair", [10, 9, 7, 5]],
      [["Ah", "Kd", "9c", "7s", "4h", "3d", "2c"], "high-card", [14, 13, 9, 7, 4]],
    ];
    const order: HandCategory[] = [
      "high-card", "pair", "two-pair", "trips", "straight",
      "flush", "full-house", "quads", "straight-flush",
    ];
    const evaluated = cases.map(([labels, category, tiebreak]) => {
      const hand = evaluateHand(cards(...labels));
      expect(hand.category).toBe(category);
      expect(hand.tiebreak).toEqual(tiebreak);
      expect(hand.cards).toHaveLength(5);
      return hand;
    });
    for (let i = 1; i < evaluated.length; i += 1) {
      expect(compareHands(evaluated[i], evaluated[i - 1])).toBeLessThan(0);
    }
    expect(order).toHaveLength(9);
    expect(evaluated.map((hand) => hand.categoryValue)).toEqual([8, 8, 7, 6, 5, 4, 3, 2, 1, 0]);
    expect(compareHands(evaluateHand(cards("Ah", "Ad", "Kc", "Qh", "9s", "4d", "2c")), evaluateHand(cards("Ac", "As", "Kd", "Qh", "9s", "4d", "2c")))).toBe(0);
  });

  it("enforces blinds, minimum raises, street order and showdown", () => {
    const board = ["Qs", "Jh", "2c", "3d", "4s"];
    const deck = [
      ...cards("As", "Ks", "Ah", "Kh"),
      ...cards(...board),
      ...createStandardDeck().filter((card) => ![...cards("As", "Ks", "Ah", "Kh"), ...cards(...board)].some((used) => used.rank === card.rank && used.suit === card.suit)),
    ];
    const table = new Table({ deck, startingStack: 1000 });
    table.startHand();
    expect(table.toAct).toBe("A");
    expect(table.state.pot).toBe(15);
    expect(table.legalActions().map((action) => action.type)).toEqual(["fold", "call", "raise", "allin"]);
    expect(() => table.act({ type: "check" })).toThrow(/illegal action check/);
    expect(() => table.act({ type: "raise", amount: 19 })).toThrow(/below minimum/);
    table.act({ type: "raise", amount: 20 });
    expect(table.toAct).toBe("B");
    expect(table.currentBet).toBe(20);
    expect(() => table.act({ type: "raise", amount: 25 })).toThrow(/below minimum/);
    table.act({ type: "raise", amount: 30 });
    expect(table.currentBet).toBe(30);
    table.act({ type: "call" });
    expect(table.street).toBe("flop");
    expect(table.board).toHaveLength(3);
    expect(table.toAct).toBe("B");
    expect(table.legalActions().map((action) => action.type)).toEqual(["fold", "check", "raise", "allin"]);
    table.act({ type: "check" });
    table.act({ type: "check" });
    expect(table.street).toBe("turn");
    table.act({ type: "check" });
    table.act({ type: "check" });
    expect(table.street).toBe("river");
    table.act({ type: "check" });
    table.act({ type: "check" });
    expect(table.street).toBe("showdown");
    expect(table.handOver).toBe(true);
    expect(table.winner).toBe("A");
    expect(table.players[0].stack).toBe(1030);
    expect(table.players[1].stack).toBe(970);

    const folded = new Table({ deck, startingStack: 1000 });
    folded.startHand();
    folded.act({ type: "fold" });
    expect(folded.handOver).toBe(true);
    expect(folded.winner).toBe("B");
    expect(folded.players[1].stack).toBe(1005);
    expect(folded.legalActions()).toEqual([]);

    const shove = new Table({ deck, startingStack: 1000 });
    shove.startHand();
    shove.act({ type: "allin" });
    expect(shove.currentBet).toBe(1000);
    shove.act({ type: "call" });
    expect(shove.street).toBe("showdown");
    expect(shove.board).toHaveLength(5);
    expect(shove.handOver).toBe(true);
  });
});
