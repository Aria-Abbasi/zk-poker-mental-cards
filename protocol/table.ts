import { RANK_LABELS, SUITS } from "./constants";

export type Suit = (typeof SUITS)[number];

export interface Card {
  rank: number;
  suit: Suit;
}

export type HandCategory =
  | "high-card"
  | "pair"
  | "two-pair"
  | "trips"
  | "straight"
  | "flush"
  | "full-house"
  | "quads"
  | "straight-flush";

const CATEGORY_VALUE: Record<HandCategory, number> = {
  "high-card": 0,
  pair: 1,
  "two-pair": 2,
  trips: 3,
  straight: 4,
  flush: 5,
  "full-house": 6,
  quads: 7,
  "straight-flush": 8,
};

const CATEGORY_LABEL: Record<HandCategory, string> = {
  "high-card": "High card",
  pair: "One pair",
  "two-pair": "Two pair",
  trips: "Three of a kind",
  straight: "Straight",
  flush: "Flush",
  "full-house": "Full house",
  quads: "Four of a kind",
  "straight-flush": "Straight flush",
};

export interface EvaluatedHand {
  category: HandCategory;
  categoryValue: number;
  tiebreak: number[];
  cards: Card[];
  label: string;
}

export function rankLabel(rank: number): string {
  if (rank < 2 || rank > 14) {
    throw new RangeError("rank outside 2..14");
  }
  return RANK_LABELS[rank - 2];
}

export function cardLabel(card: Card): string {
  return rankLabel(card.rank) + card.suit;
}

export function createStandardDeck(): Card[] {
  const deck: Card[] = [];
  for (const suit of SUITS) {
    for (let rank = 2; rank <= 14; rank += 1) {
      deck.push({ rank, suit });
    }
  }
  return deck;
}

export function shuffleCards(deck: Card[], rng: () => number = Math.random): Card[] {
  const items = deck.slice();
  for (let i = items.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [items[i], items[j]] = [items[j], items[i]];
  }
  return items;
}

function cardKey(card: Card): string {
  return card.rank + card.suit;
}

function sortedRanksDesc(cards: Card[]): number[] {
  return [...new Set(cards.map((card) => card.rank))].sort((a, b) => b - a);
}

/** Returns the high card of the best 5-rank straight, or 0. A-5 is high 5. */
function straightHigh(ranks: number[]): number {
  const present = new Set(ranks);
  for (let high = 14; high >= 6; high -= 1) {
    let complete = true;
    for (let offset = 0; offset < 5; offset += 1) {
      if (!present.has(high - offset)) {
        complete = false;
        break;
      }
    }
    if (complete) {
      return high;
    }
  }
  if ([14, 5, 4, 3, 2].every((rank) => present.has(rank))) {
    return 5;
  }
  return 0;
}

function straightCards(cards: Card[], high: number): Card[] {
  const wanted = high === 5 ? [5, 4, 3, 2, 14] : [high, high - 1, high - 2, high - 3, high - 4];
  const chosen: Card[] = [];
  for (const rank of wanted) {
    const card = cards.find((candidate) => candidate.rank === rank);
    if (card) {
      chosen.push(card);
    }
  }
  return chosen;
}

function cardsOfRanks(cards: Card[], ranks: number[]): Card[] {
  const pool = cards.slice();
  const chosen: Card[] = [];
  for (const rank of ranks) {
    const position = pool.findIndex((card) => card.rank === rank);
    if (position >= 0) {
      chosen.push(pool[position]);
      pool.splice(position, 1);
    }
  }
  return chosen;
}

function evaluateFiveToSeven(cards: Card[]): EvaluatedHand {
  const ranks = sortedRanksDesc(cards);
  const byRank = new Map<number, Card[]>();
  const bySuit = new Map<Suit, Card[]>();
  for (const card of cards) {
    byRank.set(card.rank, [...(byRank.get(card.rank) ?? []), card]);
    bySuit.set(card.suit, [...(bySuit.get(card.suit) ?? []), card]);
  }
  const groups = [...byRank.entries()].sort((a, b) => {
    if (b[1].length !== a[1].length) {
      return b[1].length - a[1].length;
    }
    return b[0] - a[0];
  });
  const counts = new Map<number, number>();
  for (const [rank, group] of groups) {
    counts.set(rank, group.length);
  }
  const flushSuit = [...bySuit.entries()].find(([, group]) => group.length >= 5);
  const kickers = (excluded: number[], limit: number): number[] =>
    ranks.filter((rank) => !excluded.includes(rank)).slice(0, limit);

  if (flushSuit) {
    const flushRanks = sortedRanksDesc(flushSuit[1]);
    const straightFlushHigh = straightHigh(flushRanks);
    if (straightFlushHigh > 0) {
      return makeResult("straight-flush", [straightFlushHigh], straightCards(flushSuit[1], straightFlushHigh));
    }
  }

  const quadsRank = ranks.find((rank) => counts.get(rank) === 4);
  if (quadsRank !== undefined) {
    const quadKicker = kickers([quadsRank], 1);
    return makeResult("quads", [quadsRank, ...quadKicker], cardsOfRanks(cards, [quadsRank, quadsRank, quadsRank, quadsRank, ...quadKicker]));
  }

  const tripRanks = ranks.filter((rank) => counts.get(rank) === 3);
  const pairRanks = ranks.filter((rank) => (counts.get(rank) ?? 0) >= 2);
  if (tripRanks.length >= 1) {
    if (pairRanks.length >= 2) {
      const trip = tripRanks[0];
      const pair = pairRanks.find((rank) => rank !== trip) ?? tripRanks[1];
      return makeResult("full-house", [trip, pair], cardsOfRanks(cards, [trip, trip, trip, pair, pair]));
    }
  }

  if (flushSuit) {
    const flushRanks = sortedRanksDesc(flushSuit[1]).slice(0, 5);
    return makeResult("flush", flushRanks, cardsOfRanks(flushSuit[1], flushRanks));
  }

  const straight = straightHigh(ranks);
  if (straight > 0) {
    return makeResult("straight", [straight], straightCards(cards, straight));
  }

  if (tripRanks.length >= 1) {
    const trip = tripRanks[0];
    const outside = kickers([trip], 2);
    return makeResult("trips", [trip, ...outside], cardsOfRanks(cards, [trip, trip, trip, ...outside]));
  }

  if (pairRanks.length >= 2) {
    const [highPair, lowPair] = pairRanks.slice(0, 2);
    const kicker = kickers([highPair, lowPair], 1);
    return makeResult("two-pair", [highPair, lowPair, ...kicker], cardsOfRanks(cards, [highPair, highPair, lowPair, lowPair, ...kicker]));
  }

  if (pairRanks.length === 1) {
    const pair = pairRanks[0];
    const outside = kickers([pair], 3);
    return makeResult("pair", [pair, ...outside], cardsOfRanks(cards, [pair, pair, ...outside]));
  }

  const top = ranks.slice(0, 5);
  return makeResult("high-card", top, cardsOfRanks(cards, top));
}

function makeResult(category: HandCategory, tiebreak: number[], cards: Card[]): EvaluatedHand {
  const detail = category === "high-card" || category === "flush" || category === "straight" || category === "straight-flush"
    ? tiebreak.map((rank) => rankLabel(rank)).join("-")
    : tiebreak.map((rank) => rankLabel(rank)).join(",");
  return {
    category,
    categoryValue: CATEGORY_VALUE[category],
    tiebreak,
    cards,
    label: CATEGORY_LABEL[category] + " (" + detail + ")",
  };
}

/** Evaluates 5, 6 or 7 cards and returns category plus ordered tiebreakers. */
export function evaluateHand(cards: Card[]): EvaluatedHand {
  if (cards.length < 5 || cards.length > 7) {
    throw new RangeError("hand evaluation expects 5 to 7 cards");
  }
  const seen = new Set<string>();
  for (const card of cards) {
    if (!SUITS.includes(card.suit) || card.rank < 2 || card.rank > 14) {
      throw new RangeError("invalid card " + String(card.rank) + String(card.suit));
    }
    const key = cardKey(card);
    if (seen.has(key)) {
      throw new RangeError("duplicate card " + key);
    }
    seen.add(key);
  }
  return evaluateFiveToSeven(cards);
}

export function compareHands(left: EvaluatedHand, right: EvaluatedHand): number {
  if (left.categoryValue !== right.categoryValue) {
    return left.categoryValue - right.categoryValue;
  }
  const length = Math.max(left.tiebreak.length, right.tiebreak.length);
  for (let index = 0; index < length; index += 1) {
    const a = left.tiebreak[index] ?? 0;
    const b = right.tiebreak[index] ?? 0;
    if (a !== b) {
      return a - b;
    }
  }
  return 0;
}

export type Street = "preflop" | "flop" | "turn" | "river" | "showdown";
export type ActionType = "fold" | "check" | "call" | "raise" | "allin";

export interface TableAction {
  type: ActionType;
  amount?: number;
}

export interface LegalAction {
  type: ActionType;
  minAmount?: number;
  maxAmount?: number;
}

export interface TablePlayer {
  id: "A" | "B";
  name: string;
  stack: number;
  committed: number;
  totalCommitted: number;
  folded: boolean;
  allIn: boolean;
  hole: Card[];
}

export interface TableOptions {
  startingStack?: number;
  smallBlind?: number;
  bigBlind?: number;
  deck?: Card[];
  rng?: () => number;
}

export interface TableState {
  street: Street;
  pot: number;
  board: Card[];
  currentBet: number;
  minRaise: number;
  toAct: "A" | "B" | null;
  handOver: boolean;
  winner: "A" | "B" | "split" | null;
  dealer: "A" | "B";
  players: TablePlayer[];
  lastAction: string;
  payout: number;
}

/**
 * Heads-up limit-free state machine.
 *
 * Side-pot simplification: with two players and effective stacks, the shorter
 * all-in commitment is the only contested amount. Any excess put in by the
 * deeper stack is returned before the pot is awarded, so there is never more
 * than one pot (documented in the README).
 */
export class Table {
  readonly startingStack: number;
  readonly smallBlind: number;
  readonly bigBlind: number;
  readonly rng: () => number;

  street: Street = "preflop";
  pot = 0;
  board: Card[] = [];
  currentBet = 0;
  minRaise = 0;
  toAct: "A" | "B" | null = null;
  handOver = false;
  winner: "A" | "B" | "split" | null = null;
  dealer: "A" | "B" = "A";
  lastAction = "Hand not started";
  payout = 0;
  showdownHands: Partial<Record<"A" | "B", EvaluatedHand>> = {};
  players: TablePlayer[];

  private deck: Card[] = [];
  private deckIndex = 0;
  private actedSinceRaise = new Set<"A" | "B">();
  private readonly injectedDeck: Card[] | null;

  constructor(options: TableOptions = {}) {
    this.startingStack = options.startingStack ?? 1000;
    this.smallBlind = options.smallBlind ?? 5;
    this.bigBlind = options.bigBlind ?? 10;
    this.rng = options.rng ?? Math.random;
    this.injectedDeck = options.deck ? options.deck.slice() : null;
    this.players = [
      { id: "A", name: "Player A", stack: this.startingStack, committed: 0, totalCommitted: 0, folded: false, allIn: false, hole: [] },
      { id: "B", name: "Player B", stack: this.startingStack, committed: 0, totalCommitted: 0, folded: false, allIn: false, hole: [] },
    ];
  }

  get state(): TableState {
    return {
      street: this.street,
      pot: this.pot,
      board: this.board.slice(),
      currentBet: this.currentBet,
      minRaise: this.minRaise,
      toAct: this.toAct,
      handOver: this.handOver,
      winner: this.winner,
      dealer: this.dealer,
      players: this.players.map((player) => ({ ...player, hole: player.hole.slice() })),
      lastAction: this.lastAction,
      payout: this.payout,
    };
  }

  private playerIndex(id: "A" | "B"): number {
    return id === "A" ? 0 : 1;
  }

  private other(id: "A" | "B"): "A" | "B" {
    return id === "A" ? "B" : "A";
  }

  startHand(): void {
    if (this.players.some((player) => player.stack <= 0)) {
      throw new Error("both seats need chips to start a hand");
    }
    this.deck = this.injectedDeck ? this.injectedDeck.slice() : shuffleCards(createStandardDeck(), this.rng);
    this.deckIndex = 0;
    this.street = "preflop";
    this.pot = 0;
    this.board = [];
    this.currentBet = 0;
    this.minRaise = this.bigBlind;
    this.handOver = false;
    this.winner = null;
    this.payout = 0;
    this.lastAction = "Blinds posted";
    this.actedSinceRaise.clear();
    this.showdownHands = {};
    for (const player of this.players) {
      player.committed = 0;
      player.totalCommitted = 0;
      player.folded = false;
      player.allIn = false;
      player.hole = [];
    }
    this.players[0].hole.push(this.draw());
    this.players[1].hole.push(this.draw());
    this.players[0].hole.push(this.draw());
    this.players[1].hole.push(this.draw());
    const smallBlindSeat = this.playerIndex(this.dealer);
    const bigBlindSeat = 1 - smallBlindSeat;
    this.postBlind(smallBlindSeat, this.smallBlind);
    this.postBlind(bigBlindSeat, this.bigBlind);
    this.currentBet = Math.max(this.players[0].committed, this.players[1].committed);
    this.toAct = this.dealer;
    if (this.players[smallBlindSeat].allIn || this.players[bigBlindSeat].allIn) {
      this.advanceStreet();
    }
  }

  private postBlind(seat: number, amount: number): void {
    const player = this.players[seat];
    const posted = Math.min(amount, player.stack);
    player.stack -= posted;
    player.committed += posted;
    player.totalCommitted += posted;
    this.pot += posted;
    if (player.stack === 0) {
      player.allIn = true;
    }
  }

  private draw(): Card {
    if (this.deckIndex >= this.deck.length) {
      throw new Error("deck exhausted");
    }
    const card = this.deck[this.deckIndex];
    this.deckIndex += 1;
    return card;
  }

  legalActions(): LegalAction[] {
    if (this.handOver || this.toAct === null) {
      return [];
    }
    const player = this.players[this.playerIndex(this.toAct)];
    const owed = this.currentBet - player.committed;
    const actions: LegalAction[] = [{ type: "fold" }];
    if (player.stack === 0) {
      return [{ type: "check" }];
    }
    if (owed === 0) {
      actions.push({ type: "check" });
    } else {
      actions.push({ type: "call", minAmount: Math.min(owed, player.stack) });
    }
    const maxTarget = player.committed + player.stack;
    const minTarget = this.currentBet + this.minRaise;
    if (player.stack > Math.max(owed, 0) && maxTarget >= minTarget) {
      actions.push({ type: "raise", minAmount: minTarget, maxAmount: maxTarget });
    }
    if (player.stack > 0) {
      actions.push({ type: "allin", maxAmount: player.stack });
    }
    return actions;
  }

  act(action: TableAction): void {
    if (this.handOver || this.toAct === null) {
      throw new Error("no action is pending");
    }
    const actorId = this.toAct;
    const legal = this.legalActions();
    const matching = legal.find((entry) => entry.type === action.type);
    if (!matching) {
      throw new Error("illegal action " + action.type + " with current bet " + String(this.currentBet));
    }
    const seat = this.playerIndex(actorId);
    const player = this.players[seat];
    switch (action.type) {
      case "fold": {
        player.folded = true;
        this.finishByFold(actorId);
        return;
      }
      case "check": {
        if (player.committed !== this.currentBet) {
          throw new Error("cannot check while facing a bet");
        }
        this.lastAction = actorId + " checks";
        break;
      }
      case "call": {
        const owed = this.currentBet - player.committed;
        const paid = Math.min(owed, player.stack);
        this.commit(player, paid);
        this.lastAction = actorId + " calls " + String(paid);
        break;
      }
      case "raise": {
        const target = action.amount ?? 0;
        if (!Number.isInteger(target)) {
          throw new Error("raise amount must be an integer");
        }
        if (matching.minAmount === undefined || matching.maxAmount === undefined) {
          throw new Error("raise is not available");
        }
        if (target < matching.minAmount) {
          throw new Error("raise below minimum: " + String(matching.minAmount));
        }
        if (target > matching.maxAmount) {
          throw new Error("raise exceeds the stack");
        }
        const previousBet = this.currentBet;
        const paid = target - player.committed;
        this.commit(player, paid);
        const increment = target - previousBet;
        this.currentBet = target;
        if (increment >= this.minRaise) {
          this.minRaise = increment;
        }
        this.actedSinceRaise.clear();
        this.lastAction = actorId + " raises to " + String(target);
        break;
      }
      case "allin": {
        const paid = player.stack;
        const previousBet = this.currentBet;
        this.commit(player, paid);
        player.allIn = player.stack === 0;
        if (player.committed > previousBet) {
          const increment = player.committed - previousBet;
          if (increment >= this.minRaise) {
            this.minRaise = increment;
            this.actedSinceRaise.clear();
          }
          this.currentBet = Math.max(this.currentBet, player.committed);
        }
        this.lastAction = actorId + " is all-in for " + String(player.committed);
        break;
      }
      default: {
        throw new Error("unsupported action");
      }
    }
    this.actedSinceRaise.add(actorId);
    if (this.isBettingRoundComplete()) {
      this.advanceStreet();
    } else {
      this.toAct = this.other(actorId);
    }
  }

  private commit(player: TablePlayer, amount: number): void {
    const paid = Math.max(0, Math.min(amount, player.stack));
    player.stack -= paid;
    player.committed += paid;
    player.totalCommitted += paid;
    this.pot += paid;
    if (player.stack === 0) {
      player.allIn = true;
    }
  }

  private isBettingRoundComplete(): boolean {
    const active = this.players.filter((player) => !player.folded);
    if (active.length < 2) {
      return true;
    }
    if (this.players.every((player) => player.allIn)) {
      return true;
    }
    if (this.players[0].committed !== this.players[1].committed) {
      return false;
    }
    const waiting = this.players.filter((player) => !player.folded && !player.allIn && !this.actedSinceRaise.has(player.id));
    return waiting.length === 0;
  }

  private advanceStreet(): void {
    if (this.handOver) {
      return;
    }
    const bothAllIn = this.players.every((player) => player.allIn || player.folded);
    if (this.street === "river" || bothAllIn) {
      while (this.board.length < 5) {
        this.dealBoard();
      }
      this.showdown();
      return;
    }
    if (this.street === "preflop") {
      this.dealBoard();
      this.dealBoard();
      this.dealBoard();
      this.street = "flop";
    } else if (this.street === "flop") {
      this.dealBoard();
      this.street = "turn";
    } else {
      this.dealBoard();
      this.street = "river";
    }
    for (const player of this.players) {
      player.committed = 0;
    }
    this.currentBet = 0;
    this.minRaise = this.bigBlind;
    this.actedSinceRaise.clear();
    const firstToAct = this.other(this.dealer);
    const firstPlayer = this.players[this.playerIndex(firstToAct)];
    this.toAct = !firstPlayer.folded && !firstPlayer.allIn ? firstToAct : this.dealer;
    this.lastAction = "Street advanced to " + this.street;
    if (this.toAct === null) {
      this.advanceStreet();
    }
  }

  private dealBoard(): void {
    if (this.board.length >= 5) {
      throw new Error("board already complete");
    }
    this.board.push(this.draw());
  }

  private finishByFold(foldedId: "A" | "B"): void {
    const winnerId = this.other(foldedId);
    this.winner = winnerId;
    this.handOver = true;
    this.toAct = null;
    this.payout = this.pot;
    this.players[this.playerIndex(winnerId)].stack += this.pot;
    this.pot = 0;
    this.street = "showdown";
    this.lastAction = winnerId + " wins the pot after a fold";
  }

  private showdown(): void {
    this.street = "showdown";
    this.toAct = null;
    const active = this.players.filter((player) => !player.folded);
    if (active.length === 1) {
      this.finishByFold(active[0].id === "A" ? "B" : "A");
      return;
    }
    if (this.board.length < 5) {
      throw new Error("showdown requires a complete board");
    }
    const hands: Partial<Record<"A" | "B", EvaluatedHand>> = {};
    for (const player of this.players) {
      hands[player.id] = evaluateHand([...player.hole, ...this.board]);
    }
    this.showdownHands = hands;
    const left = hands.A as EvaluatedHand;
    const right = hands.B as EvaluatedHand;
    const comparison = compareHands(left, right);
    this.refundUnmatchedAllIn();
    if (comparison > 0) {
      this.winner = "A";
      this.payout = this.pot;
      this.players[0].stack += this.pot;
      this.lastAction = "A wins at showdown with " + left.label;
    } else if (comparison < 0) {
      this.winner = "B";
      this.payout = this.pot;
      this.players[1].stack += this.pot;
      this.lastAction = "B wins at showdown with " + right.label;
    } else {
      this.winner = "split";
      const half = Math.floor(this.pot / 2);
      this.payout = this.pot;
      this.players[0].stack += half;
      this.players[1].stack += this.pot - half;
      this.lastAction = "Split pot: both players show " + left.label;
    }
    this.pot = 0;
    this.handOver = true;
  }

  /** Heads-up rule: unmatched excess from the deeper stack is returned. */
  private refundUnmatchedAllIn(): void {
    const [left, right] = this.players;
    if (!left.allIn && !right.allIn) {
      return;
    }
    if (left.totalCommitted === right.totalCommitted) {
      return;
    }
    const deeper = left.totalCommitted > right.totalCommitted ? left : right;
    const excess = Math.abs(left.totalCommitted - right.totalCommitted);
    const matched = Math.min(left.totalCommitted, right.totalCommitted);
    if (excess >= this.pot) {
      return;
    }
    const refund = Math.max(0, this.pot - matched * 2);
    if (refund > 0) {
      deeper.stack += refund;
      this.pot -= refund;
    }
  }
}
