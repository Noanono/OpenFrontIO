# Security Hardening Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix all High and Medium severity security vulnerabilities found in the 2026-06-01 security audit, plus the highest-risk Low findings.

**Architecture:** Changes are grouped into four independent layers: (1) Zod schema hardening in `src/core/`, (2) server-side logic fixes in `src/server/`, (3) client-side XSS/redirect fixes in `src/client/`, (4) infrastructure hardening (HTTP headers, WebSocket origin, admin token). Each layer is independently committable.

**Tech Stack:** TypeScript, Zod 4, Express, ws (WebSocket), Lit, DOMPurify, Node.js cluster

---

## Task 1: Schema hardening — `src/core/Schemas.ts`

Addresses: H-6, H-7, M-5, M-12, M-13, M-15 (partial), F-08, F-09, F-11, F-13, L-7, L-11

**Files:**
- Modify: `src/core/Schemas.ts`
- Test: `tests/core/game/GameImpl.test.ts` (existing — run after change to ensure nothing breaks)

- [ ] **Step 1: Apply all schema constraint fixes**

Open `src/core/Schemas.ts` and apply all the following changes (they are non-overlapping):

```diff
# Line 157 — ClientInfoSchema: use ID type and bounded friends array
- const ClientInfoSchema = z.object({
-   clientID: z.string(),
-   username: UsernameSchema,
-   clanTag: ClanTagSchema,
-   friends: z.array(z.string()).optional(),
- });
+ const ClientInfoSchema = z.object({
+   clientID: ID,
+   username: UsernameSchema,
+   clanTag: ClanTagSchema,
+   friends: z.array(ID).max(100).optional(),
+ });
```

```diff
# Line 235 — publicGameModifiers.startingGold: add .max()
-       startingGold: z.number().int().min(0).optional(),
+       startingGold: z.number().int().min(0).max(1_000_000_000).optional(),
```

```diff
# Line 260 — maxPlayers: add .int().min().max()
-   maxPlayers: z.number().optional(),
+   maxPlayers: z.number().int().min(1).max(500).optional(),
```

```diff
# Line 262 — spawnImmunityDuration: add .max() (30 min × 10 ticks/s = 18 000)
-   spawnImmunityDuration: z.number().int().min(0).nullable().optional(), // In ticks
+   spawnImmunityDuration: z.number().int().min(0).max(18_000).nullable().optional(), // In ticks
```

```diff
# Line 342 — SpawnIntentSchema.tile: require non-negative integer
-   tile: z.number(),
+   tile: z.number().int().min(0),
```

```diff
# Line 347 — BoatAttackIntentSchema.dst: require non-negative integer
-   dst: z.number(),
+   dst: z.number().int().min(0),
```

```diff
# Line 403 — BuildUnitIntentSchema.tile: require non-negative integer
-   tile: z.number(),
+   tile: z.number().int().min(0),
```

```diff
# Line 415 — CancelAttackIntentSchema.attackID: add format + length constraint
-   attackID: z.string(),
+   attackID: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
```

```diff
# Line 425-426 — MoveWarshipIntentSchema.unitIds and tile
-   unitIds: z.array(z.number().int()).nonempty(),
-   tile: z.number(),
+   unitIds: z.array(z.number().int().min(0)).nonempty().max(50),
+   tile: z.number().int().min(0),
```

```diff
# Line 504 — TurnSchema.intents: add .max()
-   intents: StampedIntentSchema.array(),
+   intents: StampedIntentSchema.array().max(500),
```

```diff
# Line 522 — FlagSchema: add max length
-   export const FlagSchema = z.string();
+   export const FlagSchema = z.string().max(65_536);
```

```diff
# Line 686 — turnstileToken: add max length
-   turnstileToken: z.string().nullable(),
+   turnstileToken: z.string().max(2_048).nullable(),
```

```diff
# Line 693 — ClientRejoinMessageSchema.lastTurn: require non-negative
-   lastTurn: z.number(),
+   lastTurn: z.number().int().min(0),
```

- [ ] **Step 2: Run existing tests to verify no breakage**

```bash
npx vitest --run
```

Expected: all tests pass. If a test provides a `tile: 1.5` or similar, update it to use a valid integer.

- [ ] **Step 3: Commit**

```bash
git add src/core/Schemas.ts
git commit -m "security: harden Zod schemas — add bounds on 13 fields

- maxPlayers: int, 1–500
- spawnImmunityDuration: max 18 000 ticks (30 min)
- lastTurn: min 0 (prevents negative slice attack)
- tile fields (spawn/boat/build/warship): int min 0
- attackID: format regex + max 64 chars
- unitIds: max 50 elements
- TurnSchema.intents: max 500
- FlagSchema: max 65 536 chars
- turnstileToken: max 2 048 chars
- publicGameModifiers.startingGold: max 1B
- ClientInfoSchema: use typed ID + bounded friends

Co-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>"
```

---

## Task 2: Fix `ApiSchemas.ts` — news URL protocol validation

Addresses: M-3 (href `javascript:` injection via news items)

**Files:**
- Modify: `src/core/ApiSchemas.ts`

- [ ] **Step 1: Restrict `url` field in `NewsItemSchema` to https only**

In `src/core/ApiSchemas.ts`, find `NewsItemSchema` (around line 251) and update the `url` field:

```diff
-   url: z.string().nullable().optional(),
+   url: z.string().url().startsWith("https://").nullable().optional(),
```

- [ ] **Step 2: Run tests**

```bash
npx vitest --run
```

- [ ] **Step 3: Commit**

```bash
git add src/core/ApiSchemas.ts
git commit -m "security: restrict news item URL to https:// only

Prevents javascript: URL injection via server-supplied news content.
Lit does not sanitize javascript: in href attributes.

Co-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>"
```

---

## Task 3: Crash safety — `playerBySmallID` undefined guard

Addresses: M-14 (potential TypeError crash in game worker)

**Files:**
- Modify: `src/core/game/GameImpl.ts`
- Test: `tests/core/game/GameImpl.test.ts`

- [ ] **Step 1: Add bounds check to `playerBySmallID`**

In `src/core/game/GameImpl.ts`, find `playerBySmallID` (around line 234):

```diff
   playerBySmallID(id: number): Player | TerraNullius {
     if (id === 0) {
       return this.terraNullius();
     }
-    return this._playersBySmallID[id - 1];
+    const player = this._playersBySmallID[id - 1];
+    if (player === undefined) {
+      console.error(`playerBySmallID: id ${id} out of range (max ${this._playersBySmallID.length})`);
+      return this.terraNullius();
+    }
+    return player;
   }
```

- [ ] **Step 2: Run tests**

```bash
npx vitest GameImpl --run
```

Expected: all pass.

- [ ] **Step 3: Commit**

```bash
git add src/core/game/GameImpl.ts
git commit -m "security: guard playerBySmallID against out-of-range id

Prevents uncaught TypeError crashing the game worker if an invalid
small-ID ever reaches this function. Returns TerraNullius instead.

Co-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>"
```

---

## Task 4: DOMPurify hardening — remove `style` and `class` from allowlist

Addresses: M-1 (CSS injection / UI redressing in chat and event panels)

**Files:**
- Modify: `src/core/Util.ts`

- [ ] **Step 1: Remove `style` and `class` from DOMPurify config**

In `src/core/Util.ts`, find `onlyImages` (around line 234):

```diff
 export function onlyImages(html: string) {
   return DOMPurify.sanitize(html, {
-    ALLOWED_TAGS: ["span", "img"],
-    ALLOWED_ATTR: ["src", "alt", "class", "style"],
+    ALLOWED_TAGS: ["img"],
+    ALLOWED_ATTR: ["src", "alt"],
     ALLOWED_URI_REGEXP: /^https:\/\/cdn\.jsdelivr\.net\/gh\/twitter\/twemoji/,
-    ADD_ATTR: ["style"],
   });
 }
```

The `span` tag was only needed to carry `style`/`class`. Twemoji renders as `<img>` elements — only `src` and `alt` are required.

- [ ] **Step 2: Run tests**

```bash
npx vitest --run
```

- [ ] **Step 3: Commit**

```bash
git add src/core/Util.ts
git commit -m "security: remove style/class from DOMPurify allowlist in onlyImages

style and class attributes allowed UI redressing attacks via injected
CSS in chat messages. Twemoji only needs img[src,alt] — remove span,
style, class, and ADD_ATTR entirely.

Co-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>"
```

---

## Task 5: Client security — Stripe URL validation + `apiHost` production gate

Addresses: M-2 (open redirect via Stripe URL), L-1 (`apiHost` localStorage in all builds)

**Files:**
- Modify: `src/client/Cosmetics.ts`
- Modify: `src/client/Api.ts`

- [ ] **Step 1: Validate Stripe checkout URL before navigating**

In `src/client/Cosmetics.ts`, find the `window.location.href = url` block (around line 121):

```diff
     const url = await createCheckoutSession(
       c.product.priceId,
       colorPaletteName,
     );
     if (url === false) {
       alert(translateText("store.checkout_failed"));
       return;
     }
+    if (!/^https:\/\/(checkout|billing)\.stripe\.com\//.test(url)) {
+      console.error("Unexpected checkout URL:", url);
+      alert(translateText("store.checkout_failed"));
+      return;
+    }
     window.location.href = url;
```

- [ ] **Step 2: Gate `apiHost` localStorage override to localhost only**

In `src/client/Api.ts`, find the `getApiBaseFromEnv` function (around line 268):

```diff
   if (domainname === "localhost") {
     const apiDomain = process?.env?.API_DOMAIN;
     if (apiDomain) {
       return `https://${apiDomain}`;
     }
-    return localStorage.getItem("apiHost") ?? "http://localhost:8787";
+    // Dev-only escape hatch: only available on localhost
+    if (import.meta.env.DEV) {
+      return localStorage.getItem("apiHost") ?? "http://localhost:8787";
+    }
+    return "http://localhost:8787";
   }
```

- [ ] **Step 3: Run tests**

```bash
npx vitest --run
```

- [ ] **Step 4: Commit**

```bash
git add src/client/Cosmetics.ts src/client/Api.ts
git commit -m "security: validate Stripe URL + gate apiHost override to DEV builds

- Cosmetics: verify checkout URL starts with https://checkout.stripe.com
  or https://billing.stripe.com before navigating
- Api: localStorage apiHost override now only active in import.meta.env.DEV
  builds; in prod, localhost always resolves to http://localhost:8787

Co-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>"
```

---

## Task 6: Archive endpoint authentication

Addresses: H-3 (unauthenticated `/api/archive_singleplayer_game`)

**Files:**
- Modify: `src/server/Worker.ts`
- Modify: `src/client/LocalServer.ts`

- [ ] **Step 1: Add token verification to archive endpoint in `Worker.ts`**

In `src/server/Worker.ts`, find the `/api/archive_singleplayer_game` handler (around line 234). Add the auth check after parsing the body:

```diff
   app.post("/api/archive_singleplayer_game", async (req, res) => {
     try {
       const record = req.body;

       const result = PartialGameRecordSchema.safeParse(record);
       if (!result.success) {
         const error = z.prettifyError(result.error);
         log.info(error);
         return res.status(400).json({ error });
       }
       const gameRecord = result.data;

+      // Verify the request comes from the actual player who played the game
+      const authHeader = req.headers.authorization;
+      if (!authHeader?.startsWith("Bearer ")) {
+        return res.status(401).json({ error: "Unauthorized" });
+      }
+      const tokenResult = await verifyClientToken(authHeader.substring("Bearer ".length));
+      if (tokenResult.type === "error") {
+        log.warn("archive_singleplayer_game: invalid token", { message: tokenResult.message });
+        return res.status(401).json({ error: "Unauthorized" });
+      }
+      const playerPersistentID = gameRecord.info.players[0]?.persistentID;
+      if (!playerPersistentID || tokenResult.persistentId !== playerPersistentID) {
+        log.warn("archive_singleplayer_game: token persistentID mismatch", {
+          token: tokenResult.persistentId,
+          player: playerPersistentID,
+        });
+        return res.status(403).json({ error: "Forbidden" });
+      }
+
       if (gameRecord.info.config.gameType !== GameType.Singleplayer) {
```

- [ ] **Step 2: Send auth token from client in `LocalServer.ts`**

In `src/client/LocalServer.ts`, find the `fetch` call to `archive_singleplayer_game` (around line 308). Add `getPlayToken` to the imports at the top of the file and send the Authorization header:

First, add the import. Find the existing imports block in `LocalServer.ts` and add:
```typescript
import { getPlayToken } from "./Auth";
```

Then update the fetch call:
```diff
-        return fetch(`/${workerPath}/api/archive_singleplayer_game`, {
+        const playToken = await getPlayToken();
+        return fetch(`/${workerPath}/api/archive_singleplayer_game`, {
           method: "POST",
           headers: {
             "Content-Type": "application/json",
             "Content-Encoding": "gzip",
+            Authorization: `Bearer ${playToken}`,
           },
           body: compressedData,
           keepalive: true,
         });
```

- [ ] **Step 3: Run tests**

```bash
npx vitest --run
```

- [ ] **Step 4: Commit**

```bash
git add src/server/Worker.ts src/client/LocalServer.ts
git commit -m "security: require authentication on /api/archive_singleplayer_game

Previously any unauthenticated client could POST fake game records to
pollute leaderboards. Now:
- Server: extract Bearer token, verify with verifyClientToken, check
  that token persistentID matches the single player in the record
- Client: include Authorization: Bearer <playToken> header on archive POST

Co-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>"
```

---

## Task 7: Rejoin replay cap

Addresses: M-6 (repeated rejoin with lastTurn=0 forces full history serialization)

**Files:**
- Modify: `src/server/GameServer.ts`

- [ ] **Step 1: Cap turns slice on rejoin**

In `src/server/GameServer.ts`, find `sendStartGameMsg` where `this.turns.slice(lastTurn)` is called (around line 812). Add the constant and cap logic:

```diff
+  private static readonly MAX_REPLAY_TURNS = 500;
+
   private sendStartGameMsg(
     client: Client,
     ws: WebSocket,
     lastTurn: number,
   ): void {
```

Then in the same method, update the slice:

```diff
       ws.send(
         JSON.stringify({
           type: "start",
-          turns: this.turns.slice(lastTurn),
+          turns: this.turns.slice(
+            Math.max(lastTurn, this.turns.length - GameServer.MAX_REPLAY_TURNS),
+          ),
           gameStartInfo: this.wireGameStartInfo,
           lobbyCreatedAt: this.createdAt,
           myClientID: client.clientID,
         } satisfies ServerStartGameMessage),
       );
```

- [ ] **Step 2: Run tests**

```bash
npx vitest --run
```

- [ ] **Step 3: Commit**

```bash
git add src/server/GameServer.ts
git commit -m "security: cap turns sent on rejoin to last 500

Prevents DoS via repeated rejoin with lastTurn=0 which previously
forced serialization of the entire turn history (up to 108 000 turns
in a 3-hour game).

Co-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>"
```

---

## Task 8: Turnstile fail-closed + JWK periodic refresh

Addresses: M-8 (Turnstile fails open on error), M-7 (JWK cached forever)

**Files:**
- Modify: `src/server/Worker.ts`
- Modify: `src/server/ServerEnv.ts`

- [ ] **Step 1: Change Turnstile "error" case to fail-closed**

In `src/server/Worker.ts`, find the Turnstile switch (around line 447):

```diff
             case "error":
-              // Fail open, allow the client to join.
               log.error("Turnstile token error", {
                 persistentID: persistentId,
                 gameID: clientMsg.gameID,
                 reason: turnstileResult.reason,
               });
+              ws.close(1002, "Unauthorized: Turnstile verification failed");
+              return;
           }
```

- [ ] **Step 2: Add periodic JWK refresh in `ServerEnv.ts`**

In `src/server/ServerEnv.ts`, add a refresh interval and a public `refreshPublicKey` method. Replace the `jwkPublicKey` static method:

```diff
   private static publicKey: JWK | null = null;
+  private static jwkRefreshInterval: ReturnType<typeof setInterval> | null = null;
+
+  static startJwkRefresh(intervalMs = 10 * 60 * 1000): void {
+    if (ServerEnv.jwkRefreshInterval) return;
+    ServerEnv.jwkRefreshInterval = setInterval(async () => {
+      try {
+        await ServerEnv.refreshPublicKey();
+      } catch (e) {
+        console.error("Background JWK refresh failed:", e);
+      }
+    }, intervalMs);
+  }
+
+  private static async refreshPublicKey(): Promise<void> {
+    const jwksUrl = ServerEnv.jwtIssuer() + "/.well-known/jwks.json";
+    const response = await fetch(jwksUrl);
+    if (!response.ok) {
+      throw new Error(`JWKS fetch failed: ${response.status}`);
+    }
+    const result = JwksSchema.safeParse(await response.json());
+    if (!result.success) {
+      throw new Error("Invalid JWKS: " + z.prettifyError(result.error));
+    }
+    ServerEnv.publicKey = result.data.keys[0];
+  }

   static async jwkPublicKey(): Promise<JWK> {
     if (ServerEnv.publicKey) return ServerEnv.publicKey;
-    const jwksUrl = ServerEnv.jwtIssuer() + "/.well-known/jwks.json";
-    console.log(`Fetching JWKS from ${jwksUrl}`);
-    const response = await fetch(jwksUrl);
-    if (!response.ok) {
-      const body = await response.text();
-      throw new Error(`JWKS fetch failed: ${response.status} ${body}`);
-    }
-    const result = JwksSchema.safeParse(await response.json());
-    if (!result.success) {
-      const error = z.prettifyError(result.error);
-      console.error("Error parsing JWKS", error);
-      throw new Error("Invalid JWKS");
-    }
-    ServerEnv.publicKey = result.data.keys[0];
+    await ServerEnv.refreshPublicKey();
     return ServerEnv.publicKey;
   }
```

- [ ] **Step 3: Start the refresh interval in `Worker.ts`**

In `src/server/Worker.ts`, after the express app is initialized (around line 56), start the JWK refresh. Add after the `const gm = new GameManager(log);` line:

```diff
   const gm = new GameManager(log);
+
+  // Start periodic JWK refresh (every 10 minutes) so key rotation
+  // is picked up without a server restart.
+  ServerEnv.startJwkRefresh();
```

Make sure `ServerEnv` is in the imports at the top of `Worker.ts`. It should already be imported — verify.

- [ ] **Step 4: Run tests**

```bash
npx vitest --run
```

- [ ] **Step 5: Commit**

```bash
git add src/server/Worker.ts src/server/ServerEnv.ts
git commit -m "security: Turnstile fail-closed + periodic JWK refresh

- Turnstile: change 'error' case from fail-open to fail-closed; any
  Cloudflare API error now rejects the connection
- ServerEnv: add startJwkRefresh() that refreshes the public key every
  10 minutes; Worker.ts starts the interval on startup

Co-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>"
```

---

## Task 9: GameServer hardening — `hostCheats` guard + `client.hashes` pruning

Addresses: L-11 (`hostCheats` overwritten without undefined check), M-9 (`client.hashes` unbounded)

**Files:**
- Modify: `src/server/GameServer.ts`

- [ ] **Step 1: Fix `hostCheats` unconditional assignment**

In `src/server/GameServer.ts`, find `updateGameConfig` (around line 184):

```diff
-    this.gameConfig.hostCheats = gameConfig.hostCheats;
+    if (gameConfig.hostCheats !== undefined) {
+      this.gameConfig.hostCheats = gameConfig.hostCheats;
+    }
```

- [ ] **Step 2: Prune `client.hashes` after each hash check**

In `src/server/GameServer.ts`, find the `"hash"` case (around line 564):

```diff
           case "hash": {
             client.hashes.set(clientMsg.turnNumber, clientMsg.hash);
+            // Prune old entries to prevent unbounded memory growth.
+            const MAX_STORED_HASHES = 20;
+            if (client.hashes.size > MAX_STORED_HASHES) {
+              const oldestKey = client.hashes.keys().next().value;
+              if (oldestKey !== undefined) client.hashes.delete(oldestKey);
+            }
             break;
           }
```

- [ ] **Step 3: Run tests**

```bash
npx vitest --run
```

- [ ] **Step 4: Commit**

```bash
git add src/server/GameServer.ts
git commit -m "security: fix hostCheats guard + cap client.hashes map

- updateGameConfig: add undefined check for hostCheats, consistent
  with all other fields
- hash handler: prune client.hashes to last 20 entries; previously
  a client could grow the map to ~65 000 entries

Co-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>"
```

---

## Task 10: WebSocket Origin validation

Addresses: H-2 (Cross-Site WebSocket Hijacking), M-10 (lobbies WS unauthenticated + unsandboxed)

**Files:**
- Modify: `src/server/WorkerLobbyService.ts`

- [ ] **Step 1: Add Origin validation to the upgrade handler**

In `src/server/WorkerLobbyService.ts`, find `setupUpgradeHandler` (around line 101).

First, check what the expected origin should be. The game runs at the configured audience domain. We need to allow `localhost` in dev and the production domain in prod. We'll use `ServerEnv.jwtAudience()` which already holds the audience domain.

Add a helper at the top of the class (or as a module-level function), then use it in the handler:

```diff
+  private isAllowedOrigin(origin: string | undefined): boolean {
+    if (!origin) return false;
+    const audience = ServerEnv.jwtAudience();
+    // Allow same-origin in dev
+    if (ServerEnv.env() === GameEnv.Dev) {
+      return /^https?:\/\/localhost(:\d+)?$/.test(origin);
+    }
+    return (
+      origin === `https://${audience}` ||
+      origin === `https://www.${audience}`
+    );
+  }
+
   private setupUpgradeHandler() {
     this.server.on("upgrade", (request, socket, head) => {
+      const origin = request.headers.origin;
+      if (!this.isAllowedOrigin(origin)) {
+        this.log.warn("WebSocket upgrade rejected: invalid origin", { origin });
+        socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
+        socket.destroy();
+        return;
+      }
       const pathname = request.url ?? "";
       if (pathname === "/lobbies" || pathname.endsWith("/lobbies")) {
```

Make sure `ServerEnv` and `GameEnv` are imported in `WorkerLobbyService.ts`. Check the existing imports and add if missing.

- [ ] **Step 2: Run tests**

```bash
npx vitest --run
```

- [ ] **Step 3: Verify dev game still works (manual)**

Run `npm run dev` and confirm the game loads and WebSocket connects (the dev origin check allows `localhost`).

- [ ] **Step 4: Commit**

```bash
git add src/server/WorkerLobbyService.ts
git commit -m "security: validate WebSocket Origin header (prevent CSWSH)

Adds Origin validation to the upgrade handler. Cross-site WebSocket
hijacking (CSWSH) allows any website to connect to the game/lobbies
WebSocket from a victim's browser. Now:
- Dev: only localhost origins accepted
- Prod: only https://<audience> and https://www.<audience> accepted

Co-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>"
```

---

## Task 11: HTTP security headers

Addresses: H-5 (no X-Frame-Options, HSTS, X-Content-Type-Options, etc.)

**Files:**
- Modify: `src/server/Worker.ts`
- Modify: `src/server/Master.ts`

> No new dependency needed — we add headers directly to avoid adding `helmet` to a package that already controls its dependency set carefully.

- [ ] **Step 1: Add security headers middleware to `Worker.ts`**

In `src/server/Worker.ts`, after the `app.use(compression())` line (around line 106), add:

```diff
   app.use(compression());
+
+  // Security headers
+  app.use((_req, res, next) => {
+    res.setHeader("X-Content-Type-Options", "nosniff");
+    res.setHeader("X-Frame-Options", "DENY");
+    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
+    res.setHeader("Permissions-Policy", "geolocation=(), camera=(), microphone=()");
+    if (ServerEnv.env() !== GameEnv.Dev) {
+      res.setHeader(
+        "Strict-Transport-Security",
+        "max-age=63072000; includeSubDomains",
+      );
+    }
+    next();
+  });
```

- [ ] **Step 2: Add the same middleware to `Master.ts`**

In `src/server/Master.ts`, find where the master express app is set up. Look for the `app` or `expressApp` variable. The master HTTP server handles admin/coordination routes. Add the same security headers middleware (copy the block from Step 1 verbatim).

> Note: `Master.ts` may not have an Express app if it only coordinates workers. If no Express app is found, skip this step and note it in the commit message.

- [ ] **Step 3: Run tests**

```bash
npx vitest --run
```

- [ ] **Step 4: Commit**

```bash
git add src/server/Worker.ts src/server/Master.ts
git commit -m "security: add HTTP security headers to Worker

- X-Content-Type-Options: nosniff
- X-Frame-Options: DENY
- Referrer-Policy: strict-origin-when-cross-origin
- Permissions-Policy: deny geolocation/camera/microphone
- Strict-Transport-Security: 2 years (non-dev only)

Co-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>"
```

---

## Task 12: Admin token — remove from `process.env`

Addresses: L-3 (ADMIN_TOKEN readable by all npm dependencies via `process.env`)

**Files:**
- Modify: `src/server/Master.ts`

- [ ] **Step 1: Remove `process.env.ADMIN_TOKEN` assignment**

In `src/server/Master.ts`, find lines 86–87:

```diff
   const ADMIN_TOKEN = crypto.randomBytes(16).toString("hex");
-  process.env.ADMIN_TOKEN = ADMIN_TOKEN;
```

The `ADMIN_TOKEN` is already passed to workers via the `cluster.fork()` env argument (line 101: `{ WORKER_ID: i, ADMIN_TOKEN, INSTANCE_ID }`). Removing `process.env.ADMIN_TOKEN` means the master process itself no longer exposes it to all in-process code, while workers still receive it via their own isolated `process.env` set at fork time.

Verify that `ADMIN_TOKEN` is **not** read from `process.env` anywhere in the master process code (it should only be read in `Worker.ts` via `process.env.ADMIN_TOKEN`). Run:

```bash
grep -n "process.env.ADMIN_TOKEN" src/server/Master.ts
```

Expected: 0 matches after the removal.

- [ ] **Step 2: Run tests**

```bash
npx vitest --run
```

- [ ] **Step 3: Commit**

```bash
git add src/server/Master.ts
git commit -m "security: remove ADMIN_TOKEN from process.env in master process

The token is passed to workers via cluster.fork() env args (already
present). Assigning it to process.env in the master made it readable
by any npm dependency running in the master process.

Co-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>"
```

---

## Task 13: Final verification

- [ ] **Step 1: Run full test suite**

```bash
npm test
```

Expected: all tests pass.

- [ ] **Step 2: Run linter**

```bash
npm run lint
```

Expected: no new errors.

- [ ] **Step 3: Build production bundle**

```bash
npm run build-prod
```

Expected: build succeeds, no type errors.

- [ ] **Step 4: Final summary commit (if anything was missed)**

If any minor adjustments were needed during verification, commit them:

```bash
git add -A
git commit -m "security: post-review fixes from full test suite run

Co-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>"
```

---

## Findings NOT in this plan (require infrastructure or API changes)

The following findings require changes outside this repo and are documented for the team:

| Finding | Why excluded | Recommended action |
|---|---|---|
| H-1 — No CSP | Requires nonce infrastructure (server renders `index.html` with per-request nonces) + refactor of all inline scripts | Separate project: add nonce middleware to `RenderHtml.ts`, migrate inline scripts to modules |
| H-4 — `cf-connecting-ip` spoofable | Network-level fix (firewall workers from direct access) | Block port 3001+ except from Cloudflare IP ranges at the load balancer level |
| M-16 — No WS upgrade rate limit | Requires stateful IP tracking before upgrade | Add per-IP token bucket in `setupUpgradeHandler` as follow-up |
| L-12 — Dev API key in `package.json` | Requires rotating the key + checking if it's been committed historically | Run `git log --all -S <key>` to check exposure; rotate immediately |
| M-4 — Non-intent msg rate limiting | Requires changes to `ClientMsgRateLimiter` | Follow-up ticket: add per-second limits for `hash` and `winner` message types |
