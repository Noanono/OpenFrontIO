import { Execution, Game, Unit } from "../game/Game";

export class AirstripExecution implements Execution {
  private active = true;

  constructor(private airstrip: Unit) {}

  init(_mg: Game, _ticks: number): void {}

  tick(_ticks: number): void {
    if (this.airstrip.isUnderConstruction()) {
      return;
    }
    if (!this.airstrip.isActive()) {
      this.active = false;
    }
  }

  isActive(): boolean {
    return this.active;
  }

  activeDuringSpawnPhase(): boolean {
    return false;
  }
}
