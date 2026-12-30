import type { Tale } from "../ride/tale.ts";
import type { Ride } from "../ride/ride.ts";
import type { Line } from "../story/script.ts";
import { STORY } from "../story/script.ts";
import { HALL_LENGTH } from "../world/hall-light.ts";
import { ChooseBooth, FromInes, type Travels } from "./jobs.ts";
import { Journey } from "./journey.ts";
import { Kitchen } from "./kitchen.ts";
import { OnTheWagon } from "./on-the-wagon.ts";
import { asksForALoan, inesWaves } from "./people-on-the-way.ts";
import { SAID } from "./words.ts";

/** The rides that it goes through, in this order. */
export const ENVELOPE_RIDES = ["kitties", "defi", "halt"] as const;
export type EnvelopeRide = (typeof ENVELOPE_RIDES)[number];

/** Said once the wagon has come this far, in halls, and nobody else speaks. */
interface OnTheWay {
  at: number;
  lines: () => readonly Line[];
}
const WHERE = {
  cats: { stop: "cats", hall: 4, intoHall: 5.35 },
  machines: { stop: "machines", hall: 5 },
  shop: { stop: "shop", hall: 3 },
  loan: { stop: "loan", hall: 6, intoHall: 5.35 },
} as const;
/** The yam grows from its machine to where the Yam of the story is too big, in halls. */
const YAM_GROWS = { from: 5.3, to: 7.9 };
/** Of halt, where the whole story gives back the price of a duck. */
const LAST_HALL = 7;
const LEFT_UP_FOR = 3.5;
/** Of what there was at the start. Less, and the Helpline has heard of it. */
const HAS_LOST = 65;

/** A journey of one envelope through three chapters. */
export class EnvelopeStory {
  private readonly travels: Travels = { journey: new Journey(), aboard: null, hasToldOfNotebook: false };
  private readonly kitchen = new Kitchen(this.travels.journey);
  /** What the player wants, once her mother has opened it. */
  get wants(): "again" | "whole" {
    return this.kitchen.wants;
  }
  get journey(): Journey {
    return this.travels.journey;
  }

  chapter(ride: EnvelopeRide): Tale {
    const { travels, kitchen } = this;
    const { journey } = travels;
    const isFirst = ride === "kitties", isLast = ride === "halt";
    // Nobody rides on with a pot.
    journey.takeOutOfYam();
    const scenes = STORY[ride].ride.filter(({ hall, about }) => about !== undefined && !(isLast && hall === LAST_HALL));
    return {
      reel: "envelope",
      lines: [{ hall: 0, lines: [SAID.way[isFirst ? "start" : isLast ? "shop" : "machines"]] }, ...scenes],
      jobs: isFirst ? [new FromInes(travels), new ChooseBooth(travels, WHERE.cats)] : isLast ? [new ChooseBooth(travels, WHERE.shop), new ChooseBooth(travels, WHERE.loan)] : [new ChooseBooth(travels, WHERE.machines)],
      sights: isFirst ? [{ hall: 0, side: 1, into: 6.6, x: 1.85, load: inesWaves }] : isLast ? [{ hall: 6, side: 1, into: 8.2, x: 1.95, load: asksForALoan }] : [],
      without: isLast ? [LAST_HALL] : [],
      ...(isLast && { end: { ending: kitchen, scene: kitchen.sight(LAST_HALL) } }),
      goesAlong: async (on) => {
        const aboard = await OnTheWagon.load(on, journey, () => this.takeOutOfYam(on));
        aboard.isAway = isFirst;
        travels.aboard = aboard;
        kitchen.onHandedOver = () => (aboard.isAway = aboard.isHandedOver = true);
        const waiting = this.onTheWay(ride);
        let brokenFor = 0;
        return {
          update: (dt) => {
            aboard.update(dt);
            this.sayNext(on, waiting);
            if (!journey.yam) return;
            const wasBroken = journey.yam.isBroken;
            const halls = -on.z / HALL_LENGTH;
            if (!aboard.isAway) journey.rideWithYam((halls - YAM_GROWS.from) / (YAM_GROWS.to - YAM_GROWS.from));
            if (!journey.yam.isBroken) return;
            if (!wasBroken) {
              on.services.audio.boing(0.8, 0.5);
              on.services.talk.hush();
              void on.services.talk.say([SAID.yam.breaks]);
            }
            brokenFor += dt;
            if (brokenFor > LEFT_UP_FOR) journey.takeOutOfYam();
          },
          dispose: () => aboard.dispose(),
        };
      },
    };
  }
  private takeOutOfYam({ services: { audio, talk } }: Ride): void {
    this.journey.takeOutOfYam();
    audio.pop();
    talk.hush();
    void talk.say([SAID.yam.out]);
  }
  private onTheWay(ride: EnvelopeRide): OnTheWay[] {
    const { journey } = this;
    const { way, helpline, yam } = SAID;
    if (ride === "kitties") return [{ at: 5.6, lines: () => helpline.first }];
    if (ride === "defi") return [
      { at: 0.4, lines: () => [journey.hasKitten ? way.kitten : journey.isLate ? way.late : way.first] },
      { at: 6.2, lines: () => (journey.yam && !journey.yam.isBroken ? [yam.grows] : []) },
    ];
    if (ride === "halt") return [
      { at: 4.4, lines: () => (journey.atShop > 0 ? [way.stillInThere] : journey.hasCoupons ? [way.coupons] : []) },
      { at: 4.8, lines: () => (journey.worth - journey.atShop < HAS_LOST ? helpline.afterLoss : helpline.noLoss) },
      { at: 6.85, lines: () => {
        if (!journey.hasLent) return [];
        journey.payBack();
        return [way.paidBack];
      } },
    ];
    return [];
  }
  private sayNext({ z, quests, services: { talk } }: Ride, waiting: OnTheWay[]): void {
    const [next] = waiting;
    if (!next || -z / HALL_LENGTH < next.at || talk.busy || quests.current) return;
    waiting.shift();
    const lines = next.lines();
    if (lines.length > 0) void talk.say([...lines], { givesWay: true });
  }
}
