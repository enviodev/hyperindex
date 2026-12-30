import { approach } from "../engine/math.ts";
import { BARKS } from "../story/script.ts";
import { Driver, type Way } from "./driving.ts";
import type { Ride } from "./ride.ts";
import { beside, Steering } from "./steering.ts";

/** Seconds for which whoever drives by key and comes to a job may still be pressing it. */
const KEY_IGNORED = 3;
/** Metres after a job in which the tray still hangs there, so that the torch would burn a hole in it. */
const AT_WORK = 3.2;
/** What the lamp uses up in a metre. */
const DRAINS = { usual: 0.0027, fast: 0.0077 };
/** Metres that the wagon rolls for each pixel of the mouse wheel. */
const METRES_A_PIXEL = 0.004;
/** Shares of half the picture that a pointer moves before the wagon goes by the eyes again, and not by the keys. */
const EYES_AGAIN = 0.15;

/** Moves the wagon as the driver wants it to: by key, by the mouse wheel, or by where they look. */
export class Rolling {
  /** Where the pointer was when a key or the mouse wheel took over from the eyes. Null: the wagon goes where they look. */
  keysFrom: { x: number; y: number } | null = null;
  /** 1 while the wagon stands for a job, and until it is past it. */
  atWork = 0;
  private readonly ride: Ride;
  /** What the driver has said: where to, and how. */
  private readonly driver: Driver;
  private readonly steering = new Steering();
  /** Where the wagon stood for a job, last. */
  private workedAt = Infinity;

  constructor(ride: Ride) {
    this.ride = ride;
    this.driver = new Driver(ride.z);
  }
  /** Somebody goes on faster than usual, and has no eyes for anything. */
  get isFast(): boolean {
    return this.driver.isFast;
  }

  // ---- What the driver wants ----

  private get way(): Way {
    const { quests, dressingUp, setPiece, stops, z, speed, end } = this.ride;
    const isThere = ({ kind, z: at }: (typeof stops)[number]) => (kind === "job" ? quests.isToDo(at) : kind === "mirror" ? dressingUp?.stopAt != null : kind === "street" ? setPiece.claims != null : true);
    return { z, speed, stops: stops.filter(isThere).map(({ z: at }) => at), end };
  }
  /** The same for eyes that look ahead: they are only stopped where there is something to do. It rolls past the rest slowly, as it is told of. */
  private get wayAhead(): Way {
    const { way } = this;
    return { ...way, stops: this.ride.stops.filter(({ kind, z }) => (kind === "job" || kind === "mirror") && way.stops.includes(z)).map(({ z }) => z) };
  }
  /** On to the next thing. At a job it is also the way past it, and at the end of the line whatever comes after. */
  private go(byKey = false): void {
    const { ride } = this;
    if (ride.arrived) return ride.onLever?.();
    if (ride.isStuck) return;
    ride.hands.sitBack();
    if (ride.dressingUp?.isBefore) ride.dressingUp.goOn();
    else if (ride.isHolding) return;
    if (ride.isStanding) {
      if (byKey && ride.quests.stoodFor < KEY_IGNORED) return;
      ride.quests.leave();
    }
    const wasFast = this.isFast;
    this.driver.go(this.way);
    if (this.isFast && !wasFast) ride.services.audio.fastGear();
  }
  private goBack(): void {
    const { ride } = this;
    if (ride.isStuck || ride.isHolding || !this.driver.canGoBack(ride.z)) return;
    this.driver.back(this.way);
  }
  /** Here and now. */
  stop(): void {
    if (this.ride.speed !== 0) this.ride.services.audio.brake();
    this.driver.stop();
  }
  /** Without a sound: somebody has gone straight to another place. */
  forget(): void {
    this.driver.stop();
  }
  private useKeys(): void {
    const { driver, ride } = this;
    const { hands, speed, services: { input } } = ride;
    // Whatever is held up, asked or told at the end has the keys to itself.
    input.drives = !ride.isPaused && !ride.isStuck && !ride.isHolding;
    if (ride.isPaused) return;
    if (input.justPressed("go") || input.justPressed("back") || input.wheel !== 0) this.keysFrom = { ...input.finger };
    else if (this.keysFrom && Math.hypot(input.finger.x - this.keysFrom.x, input.finger.y - this.keysFrom.y) > EYES_AGAIN) this.keysFrom = null;
    if (input.justPressed("go")) this.go(true);
    if (input.justPressed("back")) {
      if (speed > 0) this.stop();
      else this.goBack();
    }
    if (hands.claimedAt && input.drives && !ride.isStanding) driver.reachFor(hands.claimedAt.z, this.wayAhead);
    if (input.wheel !== 0 && input.drives && !hands.held && (speed === 0 || driver.isRolled)) driver.roll(input.wheel * METRES_A_PIXEL, this.way);
  }
  /** On, back or up to a thing: the wagon goes where the driver looks. */
  private steer(dt: number): void {
    const { driver, ride } = this;
    const { hands, view, z, services: { input } } = ride;
    view.touch.update(dt, input.finger, input.byTouch && !view.isFingerBusy && input.held.has("press"), input.size);
    if (ride.isPaused || ride.isStuck || ride.isHolding || ride.isStanding || this.keysFrom || hands.claimed) return;
    if (ride.temptations.some(({ isThoughtAbout }) => isThoughtAbout)) return this.stop();
    const { leaningTo } = hands;
    // Whoever has pressed a thing means it, wherever it is.
    if (leaningTo) return leaningTo.isOutside ? this.stop() : driver.goTo(beside(leaningTo.at), this.wayAhead);
    const wish = this.steering.update(dt, view.looking);
    if (wish.to === "stand") this.stop();
    else if (wish.to === "thing") driver.goTo(wish.z, this.wayAhead);
    else if (wish.to === "back") {
      if (driver.canGoBack(z) && (driver.goesTo === null || driver.goesTo < z)) driver.back(this.way);
    } else if (wish.to === "on" && (driver.goesTo === null || driver.goesTo > z)) driver.go(this.wayAhead);
  }

  // ---- What the wagon does ----

  update(dt: number): void {
    const { ride } = this;
    const { cart, hands, services: { input, audio, talk } } = ride;
    this.useKeys();
    this.steer(dt);
    const isFlat = ride.charge < 0.03;
    const { isPaused, isStanding } = ride;
    const barrier = Math.max(ride.end, ride.stopAt ?? -Infinity, ride.dressingUp?.stopAt ?? -Infinity);
    const wasMoving = ride.speed !== 0;
    const { z, speed } = this.driver.drive({ z: ride.z, speed: ride.speed }, barrier, { isLingering: hands.reaching, tellsOf: ride.teller.tellsOf, brakes: isPaused ? [0] : ride.brakes.values() }, dt);
    [ride.z, ride.speed] = [z, speed];
    if (wasMoving && speed === 0) audio.creak(1.3);
    if (!ride.arrived && z <= ride.end) ride.arrive();
    ride.charge = Math.max(0, ride.charge - Math.max(0, ride.speed) * dt * (this.isFast ? DRAINS.fast : DRAINS.usual));
    if (isFlat) ride.teller.answer(BARKS["flat"]!, true);
    this.shine(isFlat, isStanding, dt);
    ride.sounds.rolls(ride.speed, dt);
    if (!isPaused && talk.busy && input.justPressed("skip")) talk.skip();
    cart.charge.value = ride.charge;
  }
  /** What is left of the wagon's own lamp: nobody needs it where there is work to do, and whatever comes close dims it. */
  private shine(isFlat: boolean, isStanding: boolean, dt: number): void {
    const { ride } = this;
    const { cart } = ride;
    cart.power = isFlat ? (ride.chapterLook === "locks" ? 0.22 : 0.6) : 0.62 + 0.38 * Math.min(1, ride.charge * 2.4);
    if (isStanding) this.workedAt = ride.z;
    this.atWork = approach(this.atWork, this.workedAt - ride.z < AT_WORK ? 1 : 0, 4, dt);
    cart.wagon.sinkWhistle(ride.slip.asksForWhistle ? 0 : this.atWork);
    if (!ride.byLamp.staysDark) cart.power *= 1 - this.atWork;
    for (const { torch } of ride.temptations) cart.power *= torch;
    cart.power *= ride.ending.torch ?? 1;
  }
}
