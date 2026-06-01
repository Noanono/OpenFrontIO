import { Execution, Game, Unit } from "../game/Game";

export class AntiAirExecution implements Execution {
  private active = true;

  constructor(private antiAir: Unit) {}

  init(_mg: Game, _ticks: number): void {}

  tick(_ticks: number): void {
    if (this.antiAir.isUnderConstruction()) {
      return;
    }
    if (!this.antiAir.isActive()) {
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
