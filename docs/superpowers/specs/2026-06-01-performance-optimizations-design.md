# Performance Optimizations — Design Spec

**Date:** 2026-06-01  
**Scope:** All 15 optimization findings across core simulation, client rendering, server, and build config.  
**Approach:** Option B — grouped by subsystem, verified independently per group.

---

## Group 1 — Core Game Simulation

Files: `src/core/game/PlayerImpl.ts`, `src/core/game/GameImpl.ts`,  
`src/core/execution/AttackExecution.ts`, `src/core/execution/NukeExecution.ts`,  
`src/core/execution/MIRVExecution.ts`  
Verification: `npm test`

### 1.1 — `PlayerImpl.tiles()`: Remove defensive copy (Finding #2)

**Problem:** `tiles()` returns `new Set(this._tiles.values())` on every call. For a player with 500k+ tiles this allocates a massive set for every caller. The return type is `ReadonlySet` so the copy is unnecessary.

**Fix:** Return `this._tiles` directly:
```ts
tiles(): ReadonlySet<TileRef> {
  return this._tiles;
}
```

---

### 1.2 — `PlayerImpl`: Indexed alliance and request lists (Finding #5)

**Problem:** `alliances()`, `incomingAllianceRequests()`, `outgoingAllianceRequests()` all call `.filter()` on the global `mg.alliances_` / `mg.allianceRequests` arrays on every call. `toFullUpdate()` calls all three every tick per player, generating fresh arrays.

**Fix:** Add per-player lists to `PlayerImpl`:
```ts
private _alliances: MutableAlliance[] = [];
private _incomingAllianceRequests: MutableAllianceRequest[] = [];
private _outgoingAllianceRequests: MutableAllianceRequest[] = [];
```

Maintain these lists in `GameImpl` at the mutation sites:
- `addAlliance()` → push to both players' `_alliances`
- `removeAlliance()` → splice from both players' `_alliances`
- `addAllianceRequest()` → push to requestor `_outgoing` and recipient `_incoming`
- `removeAllianceRequest()` → splice from both

`alliances()`, `incomingAllianceRequests()`, `outgoingAllianceRequests()` return the array directly (as readonly).

---

### 1.3 — `PlayerImpl.sharesBorderWith()`: Zero-allocation neighbor iteration (Finding #8)

**Problem:** `this.mg.map().neighbors(border)` allocates a `TileRef[]` per border tile. With 20k border tiles this is 20k allocations per call.

**Fix:** Replace with `this.mg.forEachNeighbor(border, callback)` which already exists and avoids allocation.

---

### 1.4 — `PlayerImpl.toFullUpdate()`: Dirty-flag short-circuit (Finding #13)

**Problem:** Rebuilds `outgoingAttacks`, `incomingAttacks`, `alliances`, `embargoes` arrays every tick even if nothing has changed. The result is diffed against `lastSentUpdate` and discarded if identical.

**Fix:** Add a dirty bitflag `_dirtyFields: number = 0` to `PlayerImpl` with named bit constants:
```ts
const DIRTY_ATTACKS    = 1 << 0;
const DIRTY_ALLIANCES  = 1 << 1;
const DIRTY_EMBARGOES  = 1 << 2;
```

Set the relevant bit on every mutation (attack added/removed, alliance changed, embargo set/cleared). In `toFullUpdate()`, skip rebuilding a field if its bit is not set — use the value from `lastSentUpdate` instead. Clear all bits at end of `toFullUpdate()`.

---

### 1.5 — `GameImpl.players()` / `allPlayers()`: Cached arrays (Finding #6)

**Problem:** Both methods call `Array.from(this._players.values())` on every invocation, producing a fresh array in hot paths.

**Fix:** Add two cached arrays:
```ts
private _allPlayersCache: Player[] = [];
private _alivePlayersCache: Player[] | null = null;
```

`_allPlayersCache` is updated when a player is added. `_alivePlayersCache` is set to `null` whenever a player dies; `players()` rebuilds and caches it on the next call.

---

### 1.6 — `GameImpl.playerByClientID()`: ClientID index map (Finding #7)

**Problem:** O(n) linear scan per intent dispatch.

**Fix:** Add `private _clientIDIndex = new Map<ClientID, Player>()`. Populate on `addPlayer()`, remove on player removal. `playerByClientID()` becomes `return this._clientIDIndex.get(id) ?? null`.

---

### 1.7 — `GameImpl`: Alliance/request removal via splice (Finding #14)

**Problem:** Three locations use `.filter()` (creates new array) to remove a single element: `acceptAllianceRequest`, `rejectAllianceRequest`, `breakAlliance`.

**Fix:** Use `splice` with index lookup:
```ts
const idx = this.allianceRequests.indexOf(request);
if (idx !== -1) this.allianceRequests.splice(idx, 1);
```

Note: With Finding 1.2 in place (per-player indexed lists), these global arrays become smaller or may be removed entirely — evaluate during implementation.

---

### 1.8 — `MIRVExecution.isOverlapping()`: O(1) spatial grid (Finding #1)

**Problem:** `selectDestinations()` calls `isOverlapping(x, y, taken)` which linearly scans all accepted targets. Worst-case: 350 accepted targets × 1000 attempts = up to 350k comparisons per MIRV separation.

**Fix:** Replace the `taken: TileRef[]` linear scan with a `Set<string>` of occupied grid cells. Key each accepted target as `${Math.floor(x / minimumSpread)},${Math.floor(y / minimumSpread)}`. Overlap check becomes an O(1) set lookup:
```ts
private isOverlapping(x: number, y: number, taken: Set<string>): boolean {
  const key = `${Math.floor(x / this.minimumSpread)},${Math.floor(y / this.minimumSpread)}`;
  return taken.has(key);
}
```

On accept, add the cell key (and adjacent cells within `minimumSpread`) to the set. Update call site to pass `Set<string>` instead of `TileRef[]`.

---

### 1.9 — `AttackExecution.handleDeadDefender()`: BFS instead of 10× scan (Finding #3)

**Problem:** A `for (let i = 0; i < 10; i++)` outer loop iterates all defender tiles 10 times. Each iteration also triggers Finding 1.1's (now fixed) Set copy. The purpose is to propagate ownership to isolated tiles — 10 passes is a proxy for convergence.

**Fix:** Single BFS pass:
1. Enqueue all defender tiles.
2. For each tile, check if any neighbor is owned by `this._owner`. If yes, claim it immediately and continue. If no, re-enqueue at the back.
3. Break when queue is empty or no progress was made in a full pass.

This achieves the same convergence with one pass over the tile set.

---

### 1.10 — `NukeExecution.detonate()`: Use UnitGrid for blast radius query (Finding #4)

**Problem:** `mg.units()` does `Array.from(this._players.values()).flatMap(p => p.units())` — two allocations — and is called once per warhead per detonation. With 350 warheads in a MIRV, this is 350 full unit scans.

**Fix:** Replace the `for (const unit of mg.units())` loop with a spatial query using the existing `UnitGrid`:
```ts
const destroyed = this.mg.unitGrid.queryRadius(dst, outerRadius);
for (const unit of destroyed) { /* exempt/delete logic */ }
```

`UnitGrid.queryRadius` is O(k) where k is units in range, not O(all units). Cache the result and reuse for `redrawBuildings()` in the same detonation call (currently calls `mg.units()` a second time).

---

### 1.11 — `AttackExecution.addNeighbors()`: Cache `numOwnedByMe` per tile (Finding #10)

**Problem:** For each candidate neighbor tile, the inner `forEachNeighbor` scan counts how many of that tile's neighbors are owned by the attacker. This is a 4-lookup cost per candidate.

**Fix:** Maintain a `_neighborOwnerCache = new Map<TileRef, number>()` on `AttackExecution`. Clear it at the start of each `execute()` call (once per tick). Before computing the inner `numOwnedByMe` scan, check the cache. After the attacker claims a tile, delete cache entries for all of that tile's neighbors (they are now stale). This reduces repeated lookups for tiles that are adjacent to multiple conquered tiles in the same tick.

---

## Group 2 — Client Rendering

File: `src/client/render/gl/passes/StructurePass.ts`  
Verification: Manual visual check + no GC spikes in DevTools

### 2.1 — `StructurePass.draw()`: Pre-allocate uniform arrays (Finding #9)

**Problem:** `draw()` allocates `new Float32Array(ATLAS_COLS)` twice per frame (120 allocations/second). These arrays are populated from `settings` which is read-only at runtime.

**Fix:** Promote to class-level members:
```ts
private readonly _scales = new Float32Array(ATLAS_COLS);
private readonly _fills  = new Float32Array(ATLAS_COLS);
```

Populate once in the constructor. If a `updateSettings()` path exists, repopulate there. `draw()` simply reads from the pre-populated members.

---

## Group 3 — Server

File: `src/server/GameServer.ts`  
Verification: Server unit tests + manual reconnect test

### 3.1 — `sendStartGameMsg()`: Cap reconnect replay (Finding #11)

**Problem:** `this.turns.slice(lastTurn)` copies the full turn history (potentially 100k+ entries in long games) on every reconnect.

**Fix:** Add a constant `MAX_REPLAY_TURNS = 500`. On reconnect, use the later of the client's `lastTurn` and `(total turns - MAX_REPLAY_TURNS)`:
```ts
const startTurn = Math.max(lastTurn, this.turns.length - MAX_REPLAY_TURNS);
this.turns.slice(startTurn);
```
If the client is recent (within the cap window), `lastTurn` dominates and behaviour is unchanged. Only when the client is very far behind does the cap kick in. The cap value can be tuned based on tick rate and game state snapshot strategy.

> Note: If a client has been disconnected long enough that 500 turns isn't enough to resync, they may see stale state. This is acceptable for a gameplay tradeoff; an alternative is to emit a full game-state snapshot at intervals, but that is out of scope here.

### 3.2 — `broadcastLobbyInfo()`: Serialize shared payload once (Finding #15)

**Problem:** `JSON.stringify({ type, lobby, myClientID })` is called per client inside the loop, serializing identical `type` and `lobby` data N times.

**Fix:**
```ts
const sharedPayload = JSON.stringify({ type: "lobby_info", lobby: lobbyInfo });
// Per-client: inject myClientID
const msg = sharedPayload.slice(0, -1) + `,"myClientID":${JSON.stringify(c.clientID)}}`;
c.ws.send(msg);
```

This serializes the shared portion once and appends the per-client field as a string operation.

---

## Group 4 — Build Config

File: `vite.config.ts`  
Verification: `npm run build-prod`, check `static/assets/` chunk sizes

### 4.1 — Expanded vendor chunk splitting (Finding #12)

**Problem:** Only `pixi.js`, `howler`, and `zod` are in the `vendor` chunk. Heavy deps (`@opentelemetry/*`, `lit`, `@lit-labs/*`, `d3`) land in the main bundle, increasing initial parse time.

**Fix:** Extend `manualChunks`:
```ts
manualChunks: (id) => {
  if (["pixi.js", "howler", "zod"].some((m) => id.includes(m))) return "vendor";
  if (id.includes("@opentelemetry")) return "otel";
  if (id.includes("/lit") || id.includes("@lit-labs")) return "ui";
  if (id.includes("/d3") || id.includes("/d3-")) return "d3";
}
```

The `otel` chunk is only loaded when telemetry initializes. The `ui` chunk is loaded on first render. `d3` is only used in specific modals/visualizations.

---

## Testing

- **Group 1:** Run `npm test` after all core changes. Existing tests (`Attack.test.ts`, `MissileSilo.test.ts`, `NationMIRV.test.ts`, `AllianceRequestExecution.test.ts`, etc.) cover the changed paths. No new test files needed for mechanical fixes (1.1–1.7, 2.1, 3.2, 4.1); the BFS and spatial grid changes (1.8, 1.9, 1.10) should each have a focused test verifying correctness under the scenario that triggered the finding.
- **Group 2:** Visual regression check in dev mode.
- **Group 3:** Run server tests; manually reconnect a client after a long game to verify partial replay.
- **Group 4:** Verify chunk output sizes with `npm run build-prod`.

---

## Risk Notes

- **Finding 1.2 (per-player alliance index)**: Requires careful maintenance at all mutation sites. Missing a site means stale data. Review every location that mutates `mg.alliances_` / `mg.allianceRequests`.
- **Finding 1.4 (dirty flags)**: Dirty bits must be set at every mutation path, not just the obvious ones. Missed mutations mean stale `toFullUpdate` data. Audit all callers that modify attacks/alliances/embargoes.
- **Finding 3.1 (replay cap)**: Confirm with the team what the minimum turn count is for a valid resync. The constant `MAX_REPLAY_TURNS = 500` is a starting point.
- **Finding 1.9 (BFS)**: Verify the BFS correctly handles disconnected tile clusters (tiles with no adjacent attacker-owned neighbors). The original 10-pass approach was implicitly handling this; the BFS must not leave tiles stranded.
