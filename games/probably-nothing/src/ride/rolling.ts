import { approach } from "../engine/math.ts";
import { BARKS } from "../story/script.ts";
import { Driver, restsAt, THERE, type Way } from "./driving.ts";
import type { Ride } from "./ride.ts";
import { beside, Steering } from "./steering.ts";

/** Seconds for which whoever drives by key and comes to a job may still be pressing it. */
const KEY_IGNORED = 3;
/** Metres after a job in which the tray still hangs there, so that the torch would burn a hole in it. */
const AT_WORK = 3.2;
/** Of the speed, what something that holds it back leaves of it. */
const HOLDS_BACK = 0.5;
/** Metres a second from which on it is on its way, and doesn't just stand before something that somebody has glanced away from. */
const UNDER_WAY = 0.6;
/** How fast what it usually does follows what it does now, in shares a second. */
const GETS_USUAL = { slower: 0.25, faster: 0.4 };
/** What it is taken for until anybody knows: on the first metres there is always something to look at. */
const SETS_OFF_AT = 1.3;
/** What the lamp uses up in a metre. */
const DRAINS = 0.0027;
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
  /** How its speed changes just now, in metres a second for each second. */
  private acceleration = 0;
  /** The speed that it goes on with once the settings are shut. Null: they are. */
  private pausedAt: number | null = null;
  /** What somebody leans in to or has hold of, in line space. The wagon can't stop at once, and what it has rolled past is still what they mean. */
  private meant: { z: number; place: number | null; from: { x: number; y: number } } | null = null;
  private isRolledPast = false;
  /** Metres a second, lately. Whoever stops at everything does so at the next thing as well. Where there is work to do everybody stands. */
  private usualSpeed = SETS_OFF_AT;

  constructor(ride: Ride) {
    this.ride = ride;
    this.driver = new Driver(ride.z);
  }
  /** Somebody has pressed it twice, and has no eyes for anything: nothing beside the line holds the wagon back. */
  get isFast(): boolean {
    return this.driver.isFast;
  }

  /** Metres that it will have gone on in so many seconds, if the driver goes on as they have until now. */
  rollsIn(seconds: number): number {
    const { ride: { z, speed, brakes }, acceleration, driver: { goesTo } } = this;
    const isHeld = goesTo === null || speed < UNDER_WAY || [...brakes.values()].some((share) => share < HOLDS_BACK);
    return Math.min(z - (goesTo ?? restsAt({ z, speed, acceleration })), seconds * (isHeld ? Math.min(speed, this.usualSpeed) : this.usualSpeed));
  }

  // ---- What the driver wants ----

  private get way(): Way {
    const { ride: { quests, dressingUp, setPiece, stops, z, speed, end }, acceleration } = this;
    const isThere = ({ kind, z: at }: (typeof stops)[number]) => (kind === "job" ? quests.isToDo(at) : kind === "mirror" ? dressingUp?.stopAt != null : kind === "street" ? setPiece.claims != null : true);
    return { z, speed, acceleration, stops: stops.filter(isThere).map(({ z: at }) => at), end };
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
    this.driver.go(this.way);
  }
  private goBack(): void {
    const { ride } = this;
    if (ride.isStuck || ride.isHolding || !this.driver.canGoBack(ride.z)) return;
    this.driver.back(this.way);
  }
  /** Here and now. */
  stop(): void {
    if (this.ride.speed !== 0 && this.driver.goesTo !== null) this.ride.services.audio.brake();
    this.driver.stop();
  }
  /** Without a sound: somebody has gone straight to another place. */
  forget(): void {
    this.acceleration = 0;
    this.meant = null;
    if (this.pausedAt !== null) this.pausedAt = 0;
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
      // It takes seconds to stand still. Whoever says it again meanwhile wants more than that.
      if (speed > 0 && driver.goesTo !== null) this.stop();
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
    if (hands.leaningTo?.isOutside) return this.stop();
    this.remember();
    if (this.meant) return driver.standFor(this.meant.z, this.meant.place, this.wayAhead);
    const wish = this.steering.update(dt, view.looking);
    if (wish.to === "stand") this.stop();
    else if (wish.to === "thing") driver.standFor(wish.z, wish.place, this.wayAhead);
    else if (wish.to === "back") {
      if (driver.canGoBack(z) && (driver.goesTo === null || driver.goesTo <= z)) driver.back(this.way);
    } else if (wish.to === "on" && (driver.goesTo === null || driver.goesTo >= z)) driver.go(this.wayAhead);
  }
  /** Whoever has pressed a thing or taken hold of it means that, wherever it is. Once the wagon has rolled past it the hand is empty again, and they still mean it until they do something else. */
  private remember(): void {
    const { hands, z, services: { input } } = this.ride;
    const { leaningTo, held } = hands;
    const { x, y } = input.finger;
    if (leaningTo) this.meant = { z: leaningTo.at.z, place: beside(leaningTo.at), from: { x, y } };
    // What is aboard comes along.
    else if (held && held.owner !== "wagon") this.meant ??= { z: hands.pointOf(held).z, place: null, from: { x, y } };
    else if (this.meant && (!this.isRolledPast || input.justPressed("press") || Math.hypot(x - this.meant.from.x, y - this.meant.from.y) > EYES_AGAIN)) this.meant = null;
    this.isRolledPast = this.meant !== null && (z < this.meant.z || (this.isRolledPast && this.ride.speed <= 0));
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
    // Behind the settings everything stands still, and goes on as it was.
    if (isPaused && this.pausedAt === null) [this.pausedAt, ride.speed] = [ride.speed, 0];
    else if (!isPaused && this.pausedAt !== null) [ride.speed, this.pausedAt] = [this.pausedAt, null];
    if (!isPaused) {
      const next = this.driver.drive({ z: ride.z, speed: ride.speed, acceleration: this.acceleration }, barrier, { isLingering: hands.reaching, attention: this.keysFrom ? 0 : this.steering.attention, tellsOf: ride.teller.tellsOf, brakes: ride.brakes.values() }, dt);
      [ride.z, ride.speed, this.acceleration] = [next.z, next.speed, next.acceleration];
    }
    const { z, speed } = ride;
    if (!isPaused && !isStanding) this.usualSpeed = approach(this.usualSpeed, Math.max(0, speed), speed < this.usualSpeed ? GETS_USUAL.slower : GETS_USUAL.faster, dt);
    if (wasMoving && speed === 0) audio.creak(1.3);
    if (!ride.arrived && speed === 0 && z <= ride.end + THERE) ride.arrive();
    ride.charge = Math.max(0, ride.charge - Math.max(0, speed) * dt * DRAINS);
    if (isFlat) ride.teller.answer(BARKS["flat"]!, true);
    this.shine(isFlat, isStanding, dt);
    ride.sounds.rolls(speed);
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
