import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { AuditDrawer } from "./components/AuditDrawer";
import { PracticeController, actionLabel } from "./table";
import { cardLabel, type Card } from "../../protocol/table";

const controller = new PracticeController();

type RelayState = "idle" | "checking" | "ok" | "error";

const env = (import.meta as unknown as { env?: Record<string, string> }).env ?? {};
const healthUrl = env.VITE_SIGNALING_HEALTH_URL ?? "http://127.0.0.1:8765/healthz";

function PlayingCard(props: { card?: Card; hidden?: boolean; delay?: number }): JSX.Element {
  const { card, hidden, delay = 0 } = props;
  if (!card) {
    return <div className="card card-empty" aria-label="empty board slot" />;
  }
  if (hidden) {
    return <div className="card card-back" aria-label="face down card" />;
  }
  const red = card.suit === "h" || card.suit === "d";
  return (
    <div
      className={"card " + (red ? "card-red" : "card-black")}
      style={{ animationDelay: delay + "ms" }}
      aria-label={cardLabel(card)}
    >
      <span>{cardLabel(card)}</span>
    </div>
  );
}

export default function App(): JSX.Element {
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [raiseTo, setRaiseTo] = useState("20");
  const [room, setRoom] = useState(() => "POKER-" + Math.random().toString(36).slice(2, 6).toUpperCase());
  const [relay, setRelay] = useState<{ state: RelayState; detail: string }>({
    state: "idle",
    detail: "not checked",
  });
  const [copyNote, setCopyNote] = useState("");

  const legal = useMemo(() => controller.legalActions(), [state.table]);
  const table = state.table;
  const raiseAction = legal.find((action) => action.type === "raise");
  const callAction = legal.find((action) => action.type === "call");
  const checkAction = legal.find((action) => action.type === "check");
  const allInAction = legal.find((action) => action.type === "allin");
  const foldAction = legal.find((action) => action.type === "fold");
  const playerA = table?.players[0];
  const playerB = table?.players[1];

  async function checkRelay(): Promise<void> {
    setRelay({ state: "checking", detail: "contacting relay" });
    try {
      const response = await fetch(healthUrl, { headers: { accept: "application/json" } });
      if (!response.ok) {
        throw new Error("HTTP " + response.status);
      }
      const payload = (await response.json()) as { rooms?: number; peers?: number };
      setRelay({
        state: "ok",
        detail: String(payload.rooms ?? 0) + " rooms / " + String(payload.peers ?? 0) + " peers",
      });
    } catch (error) {
      setRelay({
        state: "error",
        detail: error instanceof Error ? error.message : "relay unreachable",
      });
    }
  }

  useEffect(() => {
    void checkRelay();
  }, []);

  useEffect(() => {
    if (raiseAction && Number(raiseTo) < (raiseAction.minAmount ?? 0)) {
      setRaiseTo(String(raiseAction.minAmount ?? 0));
    }
  }, [state.table, raiseAction, raiseTo]);

  async function copyInvite(): Promise<void> {
    const invite = "Room " + room + " - open the table and start a practice hand.";
    try {
      await navigator.clipboard.writeText(invite);
      setCopyNote("Invite copied");
    } catch (error) {
      setCopyNote("Clipboard blocked by the browser");
    }
  }

  function submitRaise(): void {
    if (!raiseAction) {
      return;
    }
    const min = raiseAction.minAmount ?? 0;
    const max = raiseAction.maxAmount ?? min;
    const target = Math.min(Math.max(Number(raiseTo) || min, min), max);
    setRaiseTo(String(target));
    controller.act({ type: "raise", amount: target });
  }

  function actWith(label: string, run: () => void): void {
    setCopyNote("");
    void label;
    run();
  }

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">
            {"\u2660"}
          </span>
          <div>
            <h1>Mental Cards</h1>
            <p>Heads-up Hold&apos;em on a commutative SRA deck</p>
          </div>
        </div>
        <button className={"relay relay-" + relay.state} type="button" onClick={() => void checkRelay()}>
          <span className="dot" aria-hidden="true" />
          Relay: {relay.state} <small>{relay.detail}</small>
        </button>
      </header>

      {state.error && (
        <div className="alert" role="alert">
          {state.error}
        </div>
      )}

      {state.phase === "lobby" || state.phase === "error" ? (
        <section className="lobby">
          <p className="eyebrow">No dealer, no server-held deck</p>
          <h2>Deal a verifiable practice hand</h2>
          <p className="lede">
            Both seats run locally so you can watch the five-phase SRA protocol end to end. The shuffle
            commitments are published before a single card is opened, and the audit reconstructs every
            dealt card after the hand.
          </p>
          <label className="field">
            <span>Room code</span>
            <input
              value={room}
              onChange={(event) => setRoom(event.target.value.toUpperCase().slice(0, 12))}
              autoComplete="off"
              spellCheck={false}
              placeholder="POKER-1234"
            />
          </label>
          <div className="lobby-actions">
            <button className="primary" type="button" onClick={() => void controller.deal()} disabled={state.busy}>
              {state.busy ? "Dealing..." : "Deal practice hand"}
            </button>
            <button className="ghost" type="button" onClick={() => void copyInvite()}>
              Copy invite
            </button>
          </div>
          {copyNote && <p className="muted small">{copyNote}</p>}
          <ol className="protocol">
            <li>
              <strong>Salt</strong> Player A publishes a 32-byte deck salt; both derive 52 quadratic-residue
              representatives.
            </li>
            <li>
              <strong>Shuffle A</strong> A encrypts with e<sub>A</sub>, shuffles and commits to the exact order.
            </li>
            <li>
              <strong>Shuffle B</strong> B verifies, double-encrypts with e<sub>B</sub>, reshuffles and commits.
            </li>
            <li>
              <strong>Mask</strong> A strips e<sub>A</sub> and re-masks each card with a unique key.
            </li>
            <li>
              <strong>Deal &amp; audit</strong> Only dealt indices open; showdown releases the chain for
              recomputation.
            </li>
          </ol>
        </section>
      ) : (
        <section className="table-shell">
          <div className="table-meta">
            <span className="pill">{room}</span>
            <span className="pill pill-dark">SRA / RFC 3526 2048-bit</span>
            <span className="pill pill-dark">Street: {table?.street ?? "dealing"}</span>
            <button className="ghost small" type="button" onClick={() => void controller.deal()}>
              New hand
            </button>
          </div>

          <div className="felt">
            <div className="seat seat-a">
              <div className="seat-head">
                <span className="seat-name">Seat A {table?.dealer === "A" ? "\u00b7 dealer" : ""}</span>
                <span className="stack">{playerA?.stack ?? 0} chips</span>
              </div>
              <div className="hole-row" aria-label="Player A hole cards">
                {playerA?.hole.map((card, index) => (
                  <PlayingCard key={index} card={card} delay={index * 90} />
                ))}
              </div>
              <div className="seat-foot">
                <span>Committed {playerA?.committed ?? 0}</span>
                {playerA?.folded && <span className="badge">folded</span>}
                {playerA?.allIn && <span className="badge">all-in</span>}
              </div>
            </div>

            <div className="board">
              <div className="board-cards">
                {[0, 1, 2, 3, 4].map((index) => {
                  const card = table?.board[index];
                  return <PlayingCard key={index} card={card} delay={index * 70} />;
                })}
              </div>
              <div className="pot">
                <span>Pot</span>
                <strong>{table?.pot ?? 0}</strong>
                <small>
                  to call{" "}
                  {Math.max(
                    (table?.currentBet ?? 0) -
                      (table?.players.find((seat) => seat.id === table?.toAct)?.committed ?? 0),
                    0,
                  )}
                </small>
              </div>
            </div>

            <div className="seat seat-b">
              <div className="seat-head">
                <span className="seat-name">Seat B {table?.dealer === "B" ? "\u00b7 dealer" : ""}</span>
                <span className="stack">{playerB?.stack ?? 0} chips</span>
              </div>
              <div className="hole-row" aria-label="Player B hole cards">
                {playerB?.hole.map((card, index) => (
                  <PlayingCard key={index} card={card} delay={index * 90} />
                ))}
              </div>
              <div className="seat-foot">
                <span>Committed {playerB?.committed ?? 0}</span>
                {playerB?.folded && <span className="badge">folded</span>}
                {playerB?.allIn && <span className="badge">all-in</span>}
              </div>
            </div>
          </div>

          <div className="action-bar" aria-live="polite">
            <div className="turn">
              {table?.handOver ? (
                <strong>{table.winner === "split" ? "Split pot" : "Seat " + table.winner + " wins"}</strong>
              ) : (
                <strong>Seat {table?.toAct ?? "-"} to act</strong>
              )}
              <span>{table?.lastAction}</span>
            </div>
            <div className="actions">
              <button type="button" className="ghost" onClick={() => actWith("fold", () => controller.act({ type: "fold" }))} disabled={!foldAction}>
                Fold
              </button>
              {callAction ? (
                <button type="button" className="ghost" onClick={() => actWith("call", () => controller.act({ type: "call" }))}>
                  Call {callAction.minAmount}
                </button>
              ) : (
                <button
                  type="button"
                  className="ghost"
                  onClick={() => actWith("check", () => controller.act({ type: "check" }))}
                  disabled={!checkAction}
                >
                  Check
                </button>
              )}
              {raiseAction && (
                <div className="raise">
                  <input
                    type="number"
                    aria-label="raise amount"
                    value={raiseTo}
                    min={raiseAction.minAmount}
                    max={raiseAction.maxAmount}
                    onChange={(event) => setRaiseTo(event.target.value)}
                  />
                  <button type="button" className="primary" onClick={submitRaise}>
                    Raise to
                  </button>
                </div>
              )}
              <button
                type="button"
                className="danger"
                onClick={() => actWith("allin", () => controller.act({ type: "allin" }))}
                disabled={!allInAction}
              >
                All-in
              </button>
              <button
                type="button"
                className="audit-button"
                onClick={() => {
                  void controller.requestAudit();
                  setDrawerOpen(true);
                }}
                disabled={!state.audit && !table?.handOver}
              >
                Open audit {state.audit ? (state.audit.ok ? "\u2713" : "!") : ""}
              </button>
            </div>
          </div>

          <p className="muted small">
            Practice table: both seats share this browser so both hole cards are visible. The deck, the
            commitments and the audit are produced by the same protocol modules the remote table uses.
          </p>
        </section>
      )}

      <AuditDrawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        report={state.audit}
        commitments={state.commitments}
        keyReveals={state.keyReveals}
        saltHex={state.saltHex}
        busy={state.busy && !state.audit}
      />

      <footer className="footer">
        <span>SRA mental poker - no dealer, no trusted shuffle</span>
        <span>{state.saltHex ? "salt " + state.saltHex.slice(0, 12) + "..." : "salt generated per hand"}</span>
      </footer>
    </div>
  );
}
