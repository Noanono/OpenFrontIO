import {
  Execution,
  Game,
  MessageType,
  Player,
  Unit,
  UnitType,
} from "../game/Game";
import { TileRef } from "../game/GameMap";
import { PathFinding } from "../pathfinding/PathFinder";
import { PathStatus, SteppingPathFinder } from "../pathfinding/types";
import { AttackExecution } from "./AttackExecution";

/**
 * Number of ticks during which the player's auto-cluster-removal (enclave
 * cleanup) is suspended after a successful paradrop landing. This prevents the
 * freshly-conquered tile from being immediately deleted as an isolated
 * cluster surrounded by enemy territory, giving the resulting AttackExecution
 * time to expand the foothold.
 */
const PARADROP_CLUSTER_HOLD_TICKS = 100;

export class ParadropExecution implements Execution {
  private active = true;
  private plane: Unit | undefined;
  private pathFinder: SteppingPathFinder<TileRef>;
  private mg: Game;
  private troops: number;
  private interceptedBy = new Set<number>();
  private engagedAntiAir: number[] = [];
  private airstripBusySet = false;

  constructor(
    private player: Player,
    public readonly airstripUnit: Unit,
    private targetTile: TileRef,
    private requestedTroops: number,
  ) {
    this.troops = requestedTroops;
  }

  private cleanup(): void {
    if (this.plane) {
      this.mg.clearAntiAirEngagementsForPlane(this.plane.id());
    }
    if (this.airstripBusySet) {
      this.player.setAirstripBusy(this.airstripUnit.id(), false);
      this.airstripBusySet = false;
    }
  }

  init(mg: Game, _ticks: number): void {
    this.mg = mg;
    this.pathFinder = PathFinding.Air(mg);

    if (!this.airstripUnit.isActive()) {
      this.active = false;
      return;
    }

    const cost = this.mg.config().paradropTroopCost(this.requestedTroops, this.player);
    if (this.player.gold() < cost) {
      this.mg.displayMessage(
        "events_display.not_enough_gold",
        MessageType.ATTACK_FAILED,
        this.player.id(),
      );
      this.active = false;
      return;
    }
    if (this.player.troops() < this.requestedTroops) {
      this.mg.displayMessage(
        "events_display.not_enough_troops",
        MessageType.ATTACK_FAILED,
        this.player.id(),
      );
      this.active = false;
      return;
    }

    if (this.player.isAirstripBusy(this.airstripUnit.id())) {
      console.warn(
        `paradrop: airstrip ${this.airstripUnit.id()} is already busy`,
      );
      this.active = false;
      return;
    }

    this.player.removeGold(cost);
    this.player.setAirstripBusy(this.airstripUnit.id(), true);
    this.airstripBusySet = true;
  }

  tick(_ticks: number): void {
    if (!this.active) return;

    if (!this.airstripUnit.isActive()) {
      // Airstrip destroyed mid-flight — troops are lost
      this.cleanup();
      this.plane?.delete(false);
      this.active = false;
      return;
    }

    if (this.plane === undefined) {
      this.plane = this.player.buildUnit(
        UnitType.ParadropPlane,
        this.airstripUnit.tile(),
        {},
      );
    }

    if (!this.plane.isActive()) {
      this.cleanup();
      this.active = false;
      return;
    }

    const speed = this.mg.config().paradropSpeed();
    for (let i = 0; i < speed; i++) {
      const result = this.pathFinder.next(this.plane.tile(), this.targetTile);
      if (result.status === PathStatus.COMPLETE) {
        this.land();
        return;
      } else if (result.status === PathStatus.NEXT) {
        this.plane.move(result.node);
        this.checkAntiAir();
        if (this.troops <= 0) {
          this.mg.displayMessage(
            "events_display.paradrop_intercepted",
            MessageType.ATTACK_FAILED,
            this.player.id(),
          );
          this.cleanup();
          this.plane.delete(false);
          this.active = false;
          return;
        }
      }
    }
  }

  private checkAntiAir(): void {
    if (this.plane === undefined) return;
    const radius = this.mg.config().antiAirRadius();
    const radiusSq = radius * radius;
    const interceptionRate = this.mg.config().antiAirInterceptionRate();

    const nearbyAntiAir = this.mg.nearbyUnits(
      this.plane.tile(),
      radius,
      UnitType.AntiAir,
      ({ unit }) => {
        if (!unit.isActive() || unit.isUnderConstruction()) return false;
        // Only enemy Anti-Air intercepts
        if (unit.owner() === this.player) return false;
        if (this.player.isFriendly(unit.owner() as Player)) return false;
        // Each Anti-Air can only intercept a given drop once
        if (this.interceptedBy.has(unit.id())) return false;
        // Each Anti-Air can only engage one plane at a time
        if (!this.mg.isAntiAirAvailable(unit.id())) return false;
        return (
          this.mg.euclideanDistSquared(this.plane!.tile(), unit.tile()) <=
          radiusSq
        );
      },
    );

    for (const { unit: aa } of nearbyAntiAir) {
      this.interceptedBy.add(aa.id());
      this.engagedAntiAir.push(aa.id());
      this.mg.registerAntiAirEngagement(aa.id(), this.plane!.id());
      const killed = Math.ceil(this.troops * interceptionRate);
      this.troops = Math.max(0, this.troops - killed);
      this.mg.displayMessage(
        "events_display.paradrop_anti_air_intercept",
        MessageType.SAM_HIT,
        aa.owner().id(),
        undefined,
        { killed },
      );
    }
  }

  private land(): void {
    if (this.plane === undefined) return;
    this.cleanup();
    this.plane.delete(false);

    if (this.troops <= 0) {
      this.active = false;
      return;
    }

    const tileOwner = this.mg.owner(this.targetTile);

    if (tileOwner === this.player) {
      // Landing on own territory — reinforce
      this.player.addTroops(this.troops);
      this.mg.displayMessage(
        "events_display.paradrop_reinforced",
        MessageType.DONATION_RECEIVED,
        this.player.id(),
        undefined,
        { troops: this.troops },
      );
    } else if (tileOwner.isPlayer() && this.player.isFriendly(tileOwner)) {
      // Landing on allied territory — return troops to owner
      this.player.addTroops(this.troops);
    } else {
      // Landing on enemy or neutral territory — establish foothold and attack
      this.player.conquer(this.targetTile);
      const targetId = tileOwner.isPlayer()
        ? tileOwner.id()
        : this.mg.terraNullius().id();
      this.mg.addExecution(
        new AttackExecution(this.troops, this.player, targetId, null, true),
      );
      // Prevent the player's cluster auto-removal (enclave cleanup) from
      // immediately deleting the freshly-paradropped foothold, which is by
      // design an isolated cluster surrounded by enemy territory.
      this.player.setParadropClusterHold(PARADROP_CLUSTER_HOLD_TICKS);
    }

    this.active = false;
  }

  isActive(): boolean {
    return this.active;
  }

  activeDuringSpawnPhase(): boolean {
    return false;
  }
}