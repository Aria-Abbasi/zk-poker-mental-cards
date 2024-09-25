import type { AuditReport } from "../../../protocol/verify";
import type { Commitments, KeyReveal } from "../table";

export interface AuditDrawerProps {
  open: boolean;
  onClose: () => void;
  report: AuditReport | null;
  commitments: Commitments | null;
  keyReveals: KeyReveal[];
  saltHex: string | null;
  busy: boolean;
}

function short(value: string): string {
  return value.length > 22 ? value.slice(0, 22) + "..." : value;
}

export function AuditDrawer(props: AuditDrawerProps): JSX.Element {
  const { open, onClose, report, commitments, keyReveals, saltHex, busy } = props;
  if (!open) {
    return <></>;
  }
  return (
    <div className="drawer-backdrop" role="presentation" onClick={onClose}>
      <aside
        className="audit-drawer"
        role="dialog"
        aria-modal="true"
        aria-label="Cryptographic fairness and audit"
        onClick={(event) => event.stopPropagation()}
      >
        <header className="drawer-header">
          <div>
            <p className="eyebrow">Verifiable shuffle</p>
            <h2>Cryptographic fairness &amp; audit</h2>
          </div>
          <button className="ghost" type="button" onClick={onClose}>
            Close
          </button>
        </header>

        {busy && <p className="muted">Opening the deck and checking every commitment...</p>}

        {!report && !busy && (
          <p className="muted">The audit unlocks when the hand ends and both seats reveal their keys.</p>
        )}

        {report && (
          <>
            <div className={"verdict " + (report.ok ? "verdict-ok" : "verdict-bad")}>
              <strong>{report.ok ? "Deck verified" : "Cheat detected"}</strong>
              <span>
                {report.ok
                  ? "All commitments, keys and openings reconstruct the committed shuffle."
                  : report.findings[0].detail}
              </span>
            </div>

            <section>
              <h3>Commitments</h3>
              <dl className="commitments">
                <div>
                  <dt>Deck salt</dt>
                  <dd>{saltHex ? short(saltHex) : "n/a"}</dd>
                </div>
                <div>
                  <dt>Player A shuffle</dt>
                  <dd>{commitments ? short(commitments.playerA) : "n/a"}</dd>
                </div>
                <div>
                  <dt>Player B shuffle</dt>
                  <dd>{commitments ? short(commitments.playerB) : "n/a"}</dd>
                </div>
                <div>
                  <dt>Per-card mask</dt>
                  <dd>{commitments ? short(commitments.masked) : "n/a"}</dd>
                </div>
              </dl>
            </section>

            <section>
              <h3>Verification steps</h3>
              <ol className="steps">
                {report.steps.map((step) => (
                  <li key={step.id} className={step.ok ? "step-ok" : "step-bad"}>
                    <span aria-hidden="true">{step.ok ? "\u2713" : "\u2717"}</span>
                    <div>
                      <strong>{step.label}</strong>
                      <p>{step.detail}</p>
                    </div>
                  </li>
                ))}
              </ol>
            </section>

            <section>
              <h3>Dealt cards and key reveals</h3>
              <table className="reveals">
                <thead>
                  <tr>
                    <th scope="col">Deck index</th>
                    <th scope="col">Card</th>
                    <th scope="col">Per-card decryption key</th>
                  </tr>
                </thead>
                <tbody>
                  {keyReveals.map((row) => (
                    <tr key={row.index}>
                      <td>{row.index}</td>
                      <td>{row.label}</td>
                      <td className="mono">{row.exponent}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="muted small">
                Only the dealt indices are opened during play. The showdown releases the mask keys and both
                shuffle permutations, which is what lets each client recompute the full ciphertext chain.
              </p>
            </section>
          </>
        )}
      </aside>
    </div>
  );
}
