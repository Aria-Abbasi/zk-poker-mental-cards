# Mental Cards

Peer-to-peer heads-up Texas Hold'em with no dealer, no server-held deck and no trusted shuffle. Two
players run a commutative SRA (Shamir–Rivest–Adleman mental-poker) protocol over the RFC 3526
2048-bit MODP group, publish cryptographic commitments before any card is opened, and reconstruct
every dealt card after the hand.

The repository contains a dependency-free TypeScript protocol core, a React table with a per-card
audit drawer, a Python WebSocket relay for SDP/ICE exchange, and test suites for both halves.

```mermaid
sequenceDiagram
    autonumber
    participant A as Player A (salt dealer)
    participant B as Player B
    participant Relay as Signaling relay
    A->>Relay: WS join(room, "A")
    B->>Relay: WS join(room, "B")
    Relay-->>A: peer_joined
    A->>B: salt (32 bytes)
    Note over A,B: Both derive R(1..52) = SHA-256("card:"+k+":"+salt)^2 mod p
    A->>B: listA = shuffle(E_eA(R)), commitmentA
    B->>B: verify commitmentA
    B->>A: listB = shuffle(E_eB(listA)), commitmentB
    A->>B: masked deck + commitmentMasked
    Note over A,B: masked[i] = (listB[i]^dA)^(a_i), one key per card
    B->>A: partial opening i = masked[i]^dB
    A->>B: opening i = partial^(da_i) = R(k)
    Note over A,B: Showdown releases eA, eB, both permutations and all per-card keys
    A->>B: full reveal
    B->>A: full reveal
    Note over A,B: Both clients recompute the chain and compare every commitment
```

## Why this exists

A conventional online card room asks both players to trust the operator. Mental poker removes the
operator: the deck is a list of ciphertexts, every shuffle is committed before the next player acts,
and dealing is a partial decryption that only works for the index being dealt. A cheating player is
caught by a deterministic audit after the hand instead of being trusted up front.

## Repository layout

| Path | Contents |
| --- | --- |
| `protocol/constants.ts` | RFC 3526 group 14 prime, subgroup order, card id/label mapping |
| `protocol/bigint.ts` | Sliding-window modPow, extended Euclid, Miller–Rabin, CSPRNG helpers, SHA-256 |
| `protocol/sra.ts` | SRA key generation, encryption, decryption, commutativity witness |
| `protocol/deck.ts` | Quadratic-residue card representatives derived from a public salt |
| `protocol/sra_mental_poker.ts` | Five-phase shuffle, mask, deal and reveal engine |
| `protocol/verify.ts` | Commitments, multiset checks, key validation, full showdown audit |
| `protocol/table.ts` | Heads-up blinds, betting, streets, seven-card hand evaluator |
| `signaling/server.py` | FastAPI WebSocket relay: room pairing, peer_left, size limits |
| `web/` | React + Vite table, practice controller, audit drawer, responsive CSS |
| `tests_python/` | 23 pytest cases for the relay |
| `web/tests/` | 18 Vitest cases for SRA, deck flow, cheats, audit negatives and table rules |

## Protocol design

Let `p` be the RFC 3526 2048-bit safe prime and `q = (p - 1) / 2`. A card representative is

```text
R(k) = SHA-256("card:" + k + ":" + saltHex)^2 mod p        for k = 1..52
```

Squaring makes every representative a quadratic residue. Since `p` is safe and every exponent is odd
(and coprime with `p - 1`), the whole protocol stays inside the prime-order subgroup of size `q`;
no ciphertext can leak a small-subgroup component. The 32-byte salt is public and is published before
either player shuffles, so both sides can recompute all 52 representatives at audit time.

Encryption with exponent `e` and decryption with `d = e^-1 mod (p - 1)` are

```text
E_e(m) = m^e mod p                     D_d(c) = c^d mod p
E_a(E_b(m)) = m^(a*b) = m^(b*a) = E_b(E_a(m))
D_a(D_b(E_a(E_b(m)))) = m
```

The five phases are:

1. **Salt.** Player A samples `salt ← {0,1}^256` and sends it. Both derive `R(1..52)`.
2. **A shuffles.** A encrypts every representative with `e_A`, applies a CSPRNG Fisher–Yates
   shuffle and publishes `listA` together with `commitA = SHA-256(listA)` (fixed-width 256-byte
   encodings, concatenated in order).
3. **B shuffles.** B checks `commitA`, double-encrypts with `e_B`, reshuffles, publishes `listB`
   and `commitB`.
4. **A masks.** A verifies `commitB`, strips its layer (`c^dA`) and re-encrypts every card with a
   unique per-card key `a_i`, publishing `masked` and `commitMasked`.
5. **Deal and showdown.** To open index `i`, B publishes `masked[i]^dB` and A publishes the
   per-card decryption `da_i`; the result is exactly `R(k)`. Only dealt indices are ever opened.
   At showdown both players reveal `e_A, e_B`, both permutations and the per-card keys, and each
   client recomputes the entire chain.

### Dealer-free table

`protocol/table.ts` implements heads-up No-Limit Hold'em with 5/10 blinds, the dealer on the small
blind, preflop action starting with the dealer, postflop action starting with the big blind, minimum
raise enforcement, all-in handling and a real seven-card evaluator (straight flush through high card,
including the A-2-3-4-5 wheel). With only two players there is at most one contested pot: an all-in
for less than the opponent's commitment returns the unmatched excess before the pot is awarded.

## Cryptographic fairness and audit

The audit drawer and `auditShowdown()` report eleven verdicts:

| Step | What is recomputed |
| --- | --- |
| Player A commitment | SHA-256 over the published `listA` matches `commitA` |
| Player B commitment | SHA-256 over the published `listB` matches `commitB` |
| Mask commitment | SHA-256 over the masked deck matches `commitMasked` |
| A ciphertext binding | `listA[i] = R(permA[i])^eA` for all 52 positions |
| Deck salt | all 52 representatives recompute from the published salt |
| B double-encryption | `listB[i] = listA[permB[i]]^eB` for all 52 positions |
| A strip | `stripped[i] = listB[i]^dA` for all 52 positions |
| A mask | `masked[i] = stripped[i]^a_i`, and every per-card key inverts |
| Deck permutation | `permA ∘ permB` is a permutation of 1..52 with no duplicates |
| Key inversion | `e_A d_A = 1`, `e_B d_B = 1 mod (p - 1)`, and all 52 per-card keys invert |
| Openings | every dealt card decrypts to a committed representative, with no repeats |

## Security argument

**A passive observer learns nothing before showdown.** The relay only forwards opaque JSON; the
published values are either hashes (commitments) or ciphertexts in a 2048-bit group. Without
`e_A`, `e_B` or the per-card keys, recovering a representative is an instance of the discrete-log
problem in the order-`q` subgroup. The masked deck additionally hides equality of plaintexts
across positions, because every position carries an independent key. A card's identity is revealed
only when both players contribute their decryption shares.

**An active cheater is caught.** Commitments fix the order before the next party acts. The audit
recomputes the chain from the revealed exponents and checks (a) each commitment, (b) each
ciphertext, (c) the composed shuffle is a permutation, (d) every dealt card comes from the committed
set, and (e) no card repeats. Substituting a ciphertext, duplicating a card, presenting a key that
does not invert, or opening a value outside the deck each raises `CheatDetectedError` with a
machine-readable `reason` and the offending `index`.

**Honest limitations.** The protocol assumes at least one player is honest and does not implement
zero-knowledge proofs of correct shuffling or masking; a malicious A can bias the masked order, and
the audit detects it only after the hand. Both players together can always reveal the deck, so there
is no collusion resistance between the two seats. The relay sees SDP/ICE metadata, not cards.

## Quickstart

Prerequisites: Node 20+ and Python 3.11+.

```bash
git clone <repository-url>
cd zk-poker-mental-cards

# Python relay
python -m pip install -e ".[dev]"
make run                     # uvicorn signaling.server:app on 0.0.0.0:8765

# Web table (second terminal)
cd web
npm install --no-audit --no-fund
npm run dev                  # http://127.0.0.1:5173
```

Open the page, keep or edit the room code and press **Deal practice hand**. Both seats run in the
browser so the full five-phase flow is visible; the audit drawer lists the three commitments, the
eleven verification steps and the per-card key reveals.

### Signaling relay

```bash
make run
curl -s http://127.0.0.1:8765/healthz
# {"status":"ok","rooms":0,"peers":0,...}
```

Connectivity check from the browser is wired to the same endpoint; the header chip shows whether the
relay is reachable.

## Environment variables

| Variable | Default | Used by | Purpose |
| --- | --- | --- | --- |
| `ZK_POKER_HOST` | `0.0.0.0` | relay | Bind address for uvicorn |
| `ZK_POKER_PORT` | `8765` | relay | Listening port |
| `ZK_POKER_LOG_LEVEL` | `INFO` | relay | Structured JSON log level |
| `ZK_POKER_MAX_MESSAGE_BYTES` | `65536` | relay | Maximum text frame size before close 1009 |
| `ZK_POKER_MAX_ROOM_NAME` | `48` | relay | Maximum room name length |
| `ZK_POKER_MAX_PLAYER_NAME` | `32` | relay | Maximum player name length |
| `VITE_SIGNALING_URL` | `ws://127.0.0.1:8765` | web | WebSocket relay endpoint |
| `VITE_SIGNALING_HEALTH_URL` | `http://127.0.0.1:8765/healthz` | web | Health check shown in the header |

Copy `.env.example` to `.env` for local overrides. The relay reads its settings at process start.

## Tests

```bash
# Python: 23 relay tests
/home/Aria/Documents/projects/.orchestration/venv/bin/python -m pytest -q

# TypeScript: typecheck, build and 18 protocol/UI tests
cd web
npx tsc --noEmit
npm run build
npx vitest run --config ../vitest.config.ts
```

Coverage highlights: the safe-prime property of `p` and `q` with a Miller–Rabin implementation,
200 random SRA round trips, a complete shuffle → deal 2+2+5 → showdown audit, a reordered deck, a
substituted ciphertext, a duplicated card, a broken key and an out-of-deck opening, ten known hand
rankings, blind/min-raise legality and street advancement.

## Performance trade-offs

- A 2048-bit modular exponentiation costs roughly 1–4 ms in Node for a 512-bit exponent. A full
  52-card double-encrypt plus shuffle finishes in well under five seconds; the test suite asserts the
  full flow, not a per-operation benchmark.
- Exponents are 512 bits. The hard problem remains discrete log in the 2048-bit group; a larger
  exponent adds cost without adding a security margin against the attacks that matter here.
- Commitments are SHA-256 over 13 KiB of fixed-width ciphertexts; hashing is negligible next to the
  exponentiations.
- WebRTC NAT traversal is the operational weak point: the relay exchanges SDP/ICE only, and a
  symmetric NAT can still require a TURN server. No card data or keys traverse the relay.
- **Current status of the browser client:** the table at `web/` is a local hot-seat practice table.
  Both seats run in one browser and execute the full five-phase protocol in-process; the signaling
  relay is exercised by the pytest suite rather than by an `RTCPeerConnection`. There is no live
  WebRTC data channel yet, so the relay chip reports the relay's health, not a peer link.

## Docker

```bash
docker compose up --build
curl -s http://127.0.0.1:8765/healthz
```

The compose service uses a pinned `python:3.12.7-slim` image, installs the relay dependencies and
declares a `healthcheck` against `/healthz`. Docker is never required for the test suites.

## License

MIT © 2024 Aria Abbasi. See LICENSE.
