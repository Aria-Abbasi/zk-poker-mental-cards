import { SUITS, cardIdToLabel } from "../../protocol/constants";
import { randomDeckSalt } from "../../protocol/deck";
import { MentalPokerDeck, type DeckReveal } from "../../protocol/sra_mental_poker";
import {
  Table,
  type ActionType,
  type Card,
  type LegalAction,
  type TableAction,
  type TableState,
} from "../../protocol/table";
import type { AuditReport } from "../../protocol/verify";

export interface KeyReveal {
  index: number;
  cardId: number;
  label: string;
  exponent: string;
}

export interface Commitments {
  playerA: string;
  playerB: string;
  masked: string;
}

export interface PracticeState {
  phase: "lobby" | "dealing" | "playing" | "error";
  table: TableState | null;
  dealt: number[];
  audit: AuditReport | null;
  commitments: Commitments | null;
  keyReveals: KeyReveal[];
  saltHex: string | null;
  error: string | null;
  busy: boolean;
}

const initialState: PracticeState = {
  phase: "lobby",
  table: null,
  dealt: [],
  audit: null,
  commitments: null,
  keyReveals: [],
  saltHex: null,
  error: null,
  busy: false,
};

/** Converts a protocol card id (1..52) into a table card. */
export function cardFromId(cardId: number): Card {
  const index = cardId - 1;
  return {
    rank: (index % 13) + 2,
    suit: SUITS[Math.floor(index / 13)],
  };
}

export function cardText(cardId: number): string {
  return cardIdToLabel(cardId);
}

function shortHex(value: string, length = 14): string {
  return value.length <= length ? value : value.slice(0, length) + "...";
}

/**
 * Runs the SRA deck locally for both seats, then feeds the nine opened cards
 * into the heads-up state machine. The practice table is deliberately hot-seat:
 * both seats share one browser, so both hole cards stay visible while the deck
 * itself is still produced by the real five-phase protocol.
 */
export class PracticeController {
  private listeners = new Set<() => void>();
  private snapshot: PracticeState = initialState;
  private table: Table | null = null;
  private deck: MentalPokerDeck | null = null;
  private reveal: DeckReveal | null = null;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): PracticeState => this.snapshot;

  private publish(patch: Partial<PracticeState>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const listener of this.listeners) {
      listener();
    }
  }

  legalActions(): LegalAction[] {
    return this.table && !this.table.handOver ? this.table.legalActions() : [];
  }

  currentTable(): Table | null {
    return this.table;
  }

  async deal(): Promise<void> {
    if (this.snapshot.busy) {
      return;
    }
    this.publish({ phase: "dealing", busy: true, error: null, audit: null, keyReveals: [], table: null });
    try {
      const deck = await MentalPokerDeck.create({ salt: randomDeckSalt() });
      await deck.commitShuffleA();
      await deck.verifyAndShuffleB();
      await deck.stripAndMaskA();
      const dealt: number[] = [];
      for (let index = 0; index < 9; index += 1) {
        dealt.push(await deck.open(index));
      }
      const table = new Table({ deck: dealt.map(cardFromId), startingStack: 1000 });
      table.startHand();
      this.deck = deck;
      this.table = table;
      this.reveal = null;
      this.publish({
        phase: "playing",
        busy: false,
        dealt,
        table: table.state,
        commitments: {
          playerA: deck.commitmentA,
          playerB: deck.commitmentB,
          masked: deck.commitmentMasked,
        },
        saltHex: deck.saltHex,
      });
      this.maybeFinish();
    } catch (error) {
      this.publish({
        phase: "error",
        busy: false,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  act(action: TableAction): void {
    if (!this.table) {
      return;
    }
    try {
      this.table.act(action);
      this.publish({ table: this.table.state, error: null });
      this.maybeFinish();
    } catch (error) {
      this.publish({ error: error instanceof Error ? error.message : String(error) });
    }
  }

  private maybeFinish(): void {
    if (!this.table || !this.table.handOver || !this.deck) {
      return;
    }
    void this.runAudit();
  }

  private async runAudit(): Promise<void> {
    if (!this.deck || this.reveal) {
      return;
    }
    try {
      this.publish({ busy: true });
      const reveal = await this.deck.reveal();
      const audit = await this.deck.audit(reveal);
      this.reveal = reveal;
      const keyReveals: KeyReveal[] = reveal.dealt.map((opening) => ({
        index: opening.index,
        cardId: opening.cardId,
        label: opening.label,
        exponent: shortHex(reveal.maskKeys[opening.index].d.toString(16), 18),
      }));
      this.publish({ audit, keyReveals, busy: false });
    } catch (error) {
      this.publish({
        busy: false,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  get existingAudit(): AuditReport | null {
    return this.snapshot.audit;
  }

  async requestAudit(): Promise<void> {
    if (!this.snapshot.audit) {
      await this.runAudit();
    }
  }

  reset(): void {
    this.table = null;
    this.deck = null;
    this.reveal = null;
    this.publish({ ...initialState });
  }
}

export function actionLabel(action: LegalAction, state: TableState): string {
  const label: Record<ActionType, string> = {
    fold: "Fold",
    check: "Check",
    call: "Call " + String(action.minAmount ?? state.currentBet),
    raise: "Raise",
    allin: "All-in",
  };
  return label[action.type];
}
