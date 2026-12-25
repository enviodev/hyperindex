import type { Ride } from "../../ride/ride.ts";
import { DuckShop } from "../machines.ts";
import type { Job, Step } from "../quest.ts";
import { TrayJob } from "./tray-job.ts";

/** The lamp over the tray, before the window shuts and after. */
const LAMP = { asking: 2.6, shut: 1.1 };

/** An elephant hands in his ticket, and gets his ticket. */
class Ticket extends TrayJob<DuckShop> {
  readonly isQuiet = true;
  readonly steps: Step[] = [
    {
      id: "ticket",
      isDone: () => this.machine.isGiven,
      act: () => {
        const [grip] = this.machine.grips;
        return grip?.enabled ? { do: "carry", grip, to: this.machine.sockets[0]! } : { do: "wait" };
      },
    },
    { id: "processing", hint: null, isDone: () => this.machine.isShut, act: () => ({ do: "wait" }) },
    // Nobody is asked for a ticket at a window that has shut.
    { id: "see", hint: null, isDone: () => this.machine.isOver, act: () => ({ do: "wait" }), begin: () => this.ride.slip.takeOff(false) },
  ];

  constructor() {
    super({ id: "halt-ticket", page: "halt", hall: 26, trayWords: "one duck, please" });
  }
  protected build({ services }: Ride): Promise<DuckShop> {
    return DuckShop.load(services.audio);
  }
  protected open(): void {
    this.machine.open();
  }
  protected get isDone(): boolean {
    return false;
  }
  protected override get lampLevel(): number {
    return this.machine.isOver ? LAMP.shut : LAMP.asking;
  }
}

export const jobs: (() => Job)[] = [() => new Ticket()];
