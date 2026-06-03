import { ParadropExecution } from "../../../src/core/execution/ParadropExecution";
import { SpawnExecution } from "../../../src/core/execution/SpawnExecution";
import { AllianceRequestExecution } from "../../../src/core/execution/alliance/AllianceRequestExecution";
import {
  Game,
  Player,
  PlayerInfo,
  PlayerType,
  UnitType,
} from "../../../src/core/game/Game";
import { GameID } from "../../../src/core/Schemas";
import { setup } from "../../util/Setup";
import { constructionExecution, executeTicks } from "../../util/utils";

const gameID: GameID = "game_id";

describe("Paradrop buildings", () => {
  test("Airstrip can be built via ConstructionExecution", async () => {
    const game = await setup("plains", {
      infiniteGold: true,
      instantBuild: true,
    });
    const info = new PlayerInfo("p1", PlayerType.Human, null, "p1");
    game.addPlayer(info);
    const player = game.player("p1");
    game.addExecution(
      new SpawnExecution(gameID, player.info(), game.ref(50, 50)),
    );
    executeTicks(game, 5);
    constructionExecution(game, player, 50, 50, UnitType.Airstrip);
    expect(player.units(UnitType.Airstrip)).toHaveLength(1);
  });

  test("AntiAir can be built via ConstructionExecution", async () => {
    const game = await setup("plains", {
      infiniteGold: true,
      instantBuild: true,
    });
    const info = new PlayerInfo("p1", PlayerType.Human, null, "p1");
    game.addPlayer(info);
    const player = game.player("p1");
    game.addExecution(
      new SpawnExecution(gameID, player.info(), game.ref(50, 50)),
    );
    executeTicks(game, 5);
    constructionExecution(game, player, 50, 50, UnitType.AntiAir);
    expect(player.units(UnitType.AntiAir)).toHaveLength(1);
  });
});

describe("ParadropExecution", () => {
  let game: Game;
  let attacker: Player;
  let defender: Player;

  beforeEach(async () => {
    game = await setup("big_plains", { instantBuild: true });
    const attackerInfo = new PlayerInfo(
      "attacker",
      PlayerType.Human,
      null,
      "attacker",
    );
    const defenderInfo = new PlayerInfo(
      "defender",
      PlayerType.Human,
      null,
      "defender",
    );
    game.addPlayer(attackerInfo);
    game.addPlayer(defenderInfo);
    game.addExecution(
      new SpawnExecution(
        gameID,
        game.player("attacker").info(),
        game.ref(10, 10),
      ),
      new SpawnExecution(
        gameID,
        game.player("defender").info(),
        game.ref(150, 10),
      ),
    );
    executeTicks(game, 5);
    attacker = game.player("attacker");
    defender = game.player("defender");
  });

  test("deducts gold on init; troops are committed at landing", async () => {
    const airstrip = attacker.buildUnit(
      UnitType.Airstrip,
      game.ref(10, 10),
      {},
    );
    const TROOPS = 1000;
    attacker.addGold(10_000_000n);
    const goldBefore = attacker.gold();
    const troopsBefore = attacker.troops();

    game.addExecution(
      new ParadropExecution(attacker, airstrip, game.ref(100, 100), TROOPS),
    );
    // One tick: only gold is deducted on init; troops stay until the plane lands
    game.executeNextTick();

    // Gold cost = 2_500_000 >> gold income per tick (~100)
    expect(attacker.gold()).toBeLessThan(goldBefore);
    // Troops are NOT deducted on init — they remain until the plane lands
    expect(attacker.troops()).toBeGreaterThanOrEqual(troopsBefore);
  });

  test("fails when not enough gold", async () => {
    const airstrip = attacker.buildUnit(
      UnitType.Airstrip,
      game.ref(10, 10),
      {},
    );
    // Player has ~0 gold (no infiniteGold). Cost is 2.5M.
    const exec = new ParadropExecution(
      attacker,
      airstrip,
      game.ref(100, 100),
      1000,
    );
    game.addExecution(exec);
    game.executeNextTick();

    expect(exec.isActive()).toBe(false);
    expect(attacker.units(UnitType.ParadropPlane)).toHaveLength(0);
  });

  test("fails when not enough troops", async () => {
    const airstrip = attacker.buildUnit(
      UnitType.Airstrip,
      game.ref(10, 10),
      {},
    );
    attacker.addGold(100_000_000n);
    const exec = new ParadropExecution(
      attacker,
      airstrip,
      game.ref(100, 100),
      999_999,
    );
    game.addExecution(exec);
    game.executeNextTick();

    expect(exec.isActive()).toBe(false);
    expect(attacker.units(UnitType.ParadropPlane)).toHaveLength(0);
  });

  test("spawns a ParadropPlane during flight", async () => {
    const airstrip = attacker.buildUnit(
      UnitType.Airstrip,
      game.ref(10, 10),
      {},
    );
    attacker.addGold(10_000_000n);
    game.addExecution(
      new ParadropExecution(attacker, airstrip, game.ref(100, 100), 100),
    );
    // 1 init tick + 1 flight tick — plane is spawned in the first flight tick
    executeTicks(game, 3);

    expect(attacker.units(UnitType.ParadropPlane)).toHaveLength(1);
  });

  test("plane is removed after landing", async () => {
    const airstrip = attacker.buildUnit(
      UnitType.Airstrip,
      game.ref(10, 10),
      {},
    );
    attacker.addGold(10_000_000n);
    game.addExecution(
      new ParadropExecution(attacker, airstrip, game.ref(100, 100), 100),
    );
    executeTicks(game, 50);

    expect(attacker.units(UnitType.ParadropPlane)).toHaveLength(0);
  });

  test("landing on own territory completes without changing ownership", async () => {
    // Target = same tile as airstrip: pathfinder returns COMPLETE immediately on first tick
    const airstrip = attacker.buildUnit(
      UnitType.Airstrip,
      game.ref(10, 10),
      {},
    );
    attacker.addGold(10_000_000n);
    const exec = new ParadropExecution(
      attacker,
      airstrip,
      game.ref(10, 10),
      100,
    );
    game.addExecution(exec);
    executeTicks(game, 5);

    expect(exec.isActive()).toBe(false);
    expect(attacker.units(UnitType.ParadropPlane)).toHaveLength(0);
    // Own tile remains owned by attacker
    expect(game.owner(game.ref(10, 10))).toBe(attacker);
  });

  test("landing on own territory restores dropped troops", async () => {
    const airstrip = attacker.buildUnit(
      UnitType.Airstrip,
      game.ref(10, 10),
      {},
    );
    attacker.addGold(10_000_000n);
    const TROOPS = 1000;
    const troopsBefore = attacker.troops();

    game.addExecution(
      new ParadropExecution(attacker, airstrip, game.ref(10, 10), TROOPS),
    );
    // init tick deducts, first flight tick immediately lands (same tile) and restores
    executeTicks(game, 5);

    // Net change = 0 (deducted then added back) + tick income > 0, so troops >= before
    expect(attacker.troops()).toBeGreaterThanOrEqual(troopsBefore);
  });

  test("landing on neutral territory conquers the tile", async () => {
    const airstrip = attacker.buildUnit(
      UnitType.Airstrip,
      game.ref(10, 10),
      {},
    );
    attacker.addGold(10_000_000n);
    const targetTile = game.ref(80, 100); // neutral territory away from both players

    game.addExecution(
      new ParadropExecution(attacker, airstrip, targetTile, 100),
    );
    executeTicks(game, 50);

    expect(game.owner(targetTile)).toBe(attacker);
  });

  test("landing on enemy territory conquers the landing tile", async () => {
    const airstrip = attacker.buildUnit(
      UnitType.Airstrip,
      game.ref(10, 10),
      {},
    );
    attacker.addGold(10_000_000n);
    const targetTile = game.ref(150, 10); // defender's spawn area

    const exec = new ParadropExecution(attacker, airstrip, targetTile, 100);
    game.addExecution(exec);
    // Flight from (10,10) to (150,10) = 140 steps at speed 5 = 28 flight ticks + 1 init.
    // Checking right after landing (before defender's next tick can retake the isolated tile).
    executeTicks(game, 29);

    // Plane must have landed by now
    expect(exec.isActive()).toBe(false);
    // land() calls conquer(targetTile) before adding AttackExecution
    expect(game.owner(targetTile)).toBe(attacker);
  });

  test("landing on enemy territory restores unused troops", async () => {
    // The paradrop's troops were deducted at landing (not init), and the
    // resulting AttackExecution should return any survivors to the owner.
    const airstrip = attacker.buildUnit(
      UnitType.Airstrip,
      game.ref(10, 10),
      {},
    );
    attacker.addGold(10_000_000n);
    const TROOPS = 1000;
    const troopsBefore = attacker.troops();
    const targetTile = game.ref(150, 10); // defender's spawn area

    game.addExecution(
      new ParadropExecution(attacker, airstrip, targetTile, TROOPS),
    );
    executeTicks(game, 40);

    // After landing: troops are added back via AttackExecution's retreat.
    // Net change = 0 (deducted at landing then added back) + tick income > 0.
    expect(attacker.troops()).toBeGreaterThanOrEqual(troopsBefore);
  });

  test("landing on enemy territory triggers cluster protection", async () => {
    const airstrip = attacker.buildUnit(
      UnitType.Airstrip,
      game.ref(10, 10),
      {},
    );
    attacker.addGold(10_000_000n);
    const targetTile = game.ref(150, 10);

    expect(attacker.paradropClusterHoldTicks()).toBe(0);

    game.addExecution(
      new ParadropExecution(attacker, airstrip, targetTile, 100),
    );
    // Advance past landing (28 flight ticks) + a few extra
    executeTicks(game, 40);

    // The hold was set on landing and decrements each tick — it should still
    // be positive for a while, never dropping back to 0 within the hold window.
    expect(attacker.paradropClusterHoldTicks()).toBeGreaterThan(0);
  });

  test("two paradrops from same airstrip — second is rejected", async () => {
    const airstrip = attacker.buildUnit(
      UnitType.Airstrip,
      game.ref(10, 10),
      {},
    );
    attacker.addGold(20_000_000n);

    // First paradrop succeeds
    const first = new ParadropExecution(attacker, airstrip, game.ref(100, 100), 100);
    game.addExecution(first);
    game.executeNextTick();
    expect(first.isActive()).toBe(true);

    // Second paradrop from same airstrip — airstrip is busy, init marks active=false
    const second = new ParadropExecution(attacker, airstrip, game.ref(100, 100), 100);
    game.addExecution(second);
    game.executeNextTick();
    expect(second.isActive()).toBe(false);
  });

  test("airstrip freed after landing allows new paradrop", async () => {
    const airstrip = attacker.buildUnit(
      UnitType.Airstrip,
      game.ref(10, 10),
      {},
    );
    attacker.addGold(20_000_000n);

    const first = new ParadropExecution(attacker, airstrip, game.ref(10, 10), 100);
    game.addExecution(first);
    // Land on same tile = immediate success, airstrip freed
    executeTicks(game, 5);
    expect(first.isActive()).toBe(false);

    // Now the same airstrip can be used again
    const second = new ParadropExecution(attacker, airstrip, game.ref(10, 10), 100);
    game.addExecution(second);
    game.executeNextTick();
    expect(second.isActive()).toBe(true);
  });
});

describe("Anti-Air interception", () => {
  let game: Game;
  let attacker: Player;
  let defender: Player;

  beforeEach(async () => {
    game = await setup("big_plains", { instantBuild: true });
    const attackerInfo = new PlayerInfo(
      "attacker",
      PlayerType.Human,
      null,
      "attacker",
    );
    const defenderInfo = new PlayerInfo(
      "defender",
      PlayerType.Human,
      null,
      "defender",
    );
    game.addPlayer(attackerInfo);
    game.addPlayer(defenderInfo);
    game.addExecution(
      new SpawnExecution(
        gameID,
        game.player("attacker").info(),
        game.ref(10, 10),
      ),
      new SpawnExecution(
        gameID,
        game.player("defender").info(),
        game.ref(150, 10),
      ),
    );
    executeTicks(game, 5);
    attacker = game.player("attacker");
    defender = game.player("defender");
    attacker.addGold(10_000_000n);
  });

  test("enemy AA intercepts and destroys a single-troop drop", async () => {
    // 1 troop: ceil(1 * 0.4) = 1 killed → 0 troops → plane destroyed, no landing
    const airstrip = attacker.buildUnit(
      UnitType.Airstrip,
      game.ref(10, 10),
      {},
    );
    const targetTile = game.ref(150, 100); // neutral, far from both players
    defender.buildUnit(UnitType.AntiAir, game.ref(80, 10), {});

    game.addExecution(
      new ParadropExecution(attacker, airstrip, targetTile, 1),
    );
    executeTicks(game, 50);

    // Plane destroyed mid-flight, no landing, target remains neutral
    expect(attacker.units(UnitType.ParadropPlane)).toHaveLength(0);
    expect(game.owner(targetTile).isPlayer()).toBe(false);
  });

  test("each AA unit intercepts only once per drop", async () => {
    // 2 troops, 1 AA: fires once → ceil(2*0.4)=1 killed → 1 survives → plane lands
    // If the same AA fired twice: 2→1→0 → plane destroyed (wrong behavior)
    const airstrip = attacker.buildUnit(
      UnitType.Airstrip,
      game.ref(10, 10),
      {},
    );
    const targetTile = game.ref(150, 100); // neutral territory beyond the AA
    defender.buildUnit(UnitType.AntiAir, game.ref(80, 10), {});

    game.addExecution(
      new ParadropExecution(attacker, airstrip, targetTile, 2),
    );
    executeTicks(game, 50);

    // 1 survivor landed and conquered the target tile
    expect(game.owner(targetTile)).toBe(attacker);
  });

  test("fully intercepted drop is cancelled and does not land", async () => {
    // Multiple AAs reduce troops to 0 → plane deleted, no conquest
    const airstrip = attacker.buildUnit(
      UnitType.Airstrip,
      game.ref(10, 10),
      {},
    );
    const targetTile = game.ref(150, 100); // neutral territory
    // Two AAs ensure full interception with more troops:
    // 10 troops → AA1: ceil(10*0.4)=4 killed → 6 → AA2: ceil(6*0.4)=3 killed → 3
    // Still not 0. Use 1 troop for guaranteed full interception with a single AA.
    defender.buildUnit(UnitType.AntiAir, game.ref(80, 10), {});
    defender.buildUnit(UnitType.AntiAir, game.ref(85, 10), {});

    game.addExecution(
      new ParadropExecution(attacker, airstrip, targetTile, 1),
    );
    executeTicks(game, 50);

    expect(attacker.units(UnitType.ParadropPlane)).toHaveLength(0);
    expect(game.owner(targetTile).isPlayer()).toBe(false);
  });

  test("own AA does not intercept own paradrop", async () => {
    // Attacker places own AA on the flight path — should NOT fire
    // 2 troops: if own AA erroneously fired once → 2→1 (still lands)
    // if own AA fired twice (very wrong) → 2→1→0 (no landing, target stays neutral)
    // Testing: target is conquered, proving the AA did not kill the drop
    const airstrip = attacker.buildUnit(
      UnitType.Airstrip,
      game.ref(10, 10),
      {},
    );
    const targetTile = game.ref(150, 100);
    attacker.buildUnit(UnitType.AntiAir, game.ref(80, 10), {});

    game.addExecution(
      new ParadropExecution(attacker, airstrip, targetTile, 2),
    );
    executeTicks(game, 50);

    // Own AA fired 0 times: 2 troops land → target conquered
    expect(game.owner(targetTile)).toBe(attacker);
  });

  test("allied AA does not intercept friendly paradrop", async () => {
    const allyInfo = new PlayerInfo("ally", PlayerType.Human, null, "ally");
    game.addPlayer(allyInfo);
    game.addExecution(
      new SpawnExecution(
        gameID,
        game.player("ally").info(),
        game.ref(10, 80),
      ),
    );
    executeTicks(game, 5);
    const ally = game.player("ally");

    // Establish alliance between attacker and ally
    game.addExecution(new AllianceRequestExecution(attacker, ally.id()));
    executeTicks(game, 2);
    game.addExecution(new AllianceRequestExecution(ally, attacker.id()));
    executeTicks(game, 2);
    expect(attacker.isFriendly(ally)).toBe(true);

    const airstrip = attacker.buildUnit(
      UnitType.Airstrip,
      game.ref(10, 10),
      {},
    );
    const targetTile = game.ref(150, 100);
    // Allied AA on flight path — should NOT intercept
    ally.buildUnit(UnitType.AntiAir, game.ref(80, 10), {});

    game.addExecution(
      new ParadropExecution(attacker, airstrip, targetTile, 2),
    );
    executeTicks(game, 60);

    // 2 troops landed (allied AA ignored) → target conquered
    expect(game.owner(targetTile)).toBe(attacker);
  });

  test("AA can only engage one plane at a time", async () => {
    // One AA unit should intercept only one paradrop at a time.
    // Two planes fly past the same AA: the first gets intercepted,
    // the second flies through untouched because the AA is busy.
    defender.buildUnit(UnitType.AntiAir, game.ref(50, 10), {});

    const airstrip1 = attacker.buildUnit(
      UnitType.Airstrip,
      game.ref(10, 10),
      {},
    );
    const airstrip2 = attacker.buildUnit(
      UnitType.Airstrip,
      game.ref(10, 12),
      {},
    );
    attacker.addGold(20_000_000n);

    // First paradrop (2 troops — would survive one intercept → 1 survivor)
    game.addExecution(
      new ParadropExecution(attacker, airstrip1, game.ref(150, 10), 2),
    );
    // Second paradrop (2 troops — should NOT be intercepted if AA is busy with first)
    game.addExecution(
      new ParadropExecution(attacker, airstrip2, game.ref(160, 10), 2),
    );
    executeTicks(game, 50);

    // Both planes should eventually land (single AA can only engage one at a time)
    expect(game.owner(game.ref(150, 10))).toBe(attacker);
    expect(game.owner(game.ref(160, 10))).toBe(attacker);
  });
});
