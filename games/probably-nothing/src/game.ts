import * as THREE from "three";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { CHAPTERS, specFor, type Chapter, type ChapterId } from "../shared/chapters.ts";
import type { LevelData } from "../shared/types.ts";
import { PIECES } from "../shared/pieces.ts";
import { Cabin, type ThingId } from "./cabin/cabin.ts";
import type { CardId } from "./collapse/cards.ts";
import type { Desktop } from "./desktop/desktop.ts";
import type { WayIn } from "./together/front-door.ts";
import { Curtain } from "./collapse/curtain.ts";
import { deedsOf } from "./collapse/deeds.ts";
import { beforeHall, FORKS, type WayBack } from "./collapse/forks.ts";
import { type Marked, scoreOf } from "./collapse/score.ts";
import { FoldedNote, type WayOn } from "./collapse/note.ts";
import { KEEPSAKES } from "./cabin/furniture.ts";
import type { ToyPicks } from "./cabin/indexer-toy.ts";
import { Backend, type IndexerRun, type Research } from "./data/backend.ts";
import { GameAudio } from "./engine/audio.ts";
import { download, isPageReachable } from "./engine/download.ts";
import { Gfx } from "./engine/gfx.ts";
import { Input } from "./engine/input.ts";
import { CueCard } from "./world/cue-card.ts";
import { line } from "./world/line.ts";
import { clamp } from "./engine/math.ts";
import { FONTS } from "./engine/text.ts";
import { Voices } from "./engine/voices.ts";
import { Ride, type Trip } from "./ride/ride.ts";
import { Save, type SaveData } from "./save.ts";
import { applySettings, type Place, type Services } from "./services.ts";
import { grownUpWord, PAGES, type PageId } from "./story/pages.ts";
import { BLANKET } from "./story/blanket-lines.ts";
import { DESKTOP } from "./story/desktop-words.ts";
import { firstCall } from "./story/first-call.ts";
import { offerTin } from "./story/tin-first.ts";
import { darkStory, PAPER_TORN } from "./story/dark-story.ts";
import { fill, formatAnswer, wrongLine } from "./story/lines.ts";
import { type Noticed, nothingNoticed, Noticing, wrongAnswer } from "./story/quorum-has-read-you.ts";
import { AFTER_THE_TIN, BACK_UP, FELL, LINE_IS_DOWN, ON_THE_STRING, PICTURE_IS_GONE, STILL_LOADING, TEMPTED, WAYS_BACK } from "./story/collapse-lines.ts";
import { nudge } from "./story/nudge.ts";
import { FIRST_SLIP, LAMP_LESSON, LOCKED, LOOK, MORNING, STORY, type Line, type Nudges, UNANSWERED } from "./story/script.ts";
import { Talk } from "./story/talk.ts";
import { measure } from "./together/measure.ts";
import type { Visit } from "./together/visit.ts";
import type { RideId } from "./together/lamp-list.ts";
import { type AnyDay, dayFrom, dressOf, famousRide, inWords, loadCalendar, loadDay, moveAddress, nearestOnTape } from "./together/any-day.ts";
import { DayEnding } from "./together/any-day-ending.ts";
import { bestFactOf } from "./together/day-fact.ts";
import { DAY_LINES, DAY_WAY, farewellFor, linesFor, notesFor } from "./together/any-day-lines.ts";
import type { Ridden } from "./together/postcard-shelf.ts";
import { Together } from "./together/together.ts";
import { isForToday, leaveTodaysPage } from "./together/todays-link.ts";

/** Where the player goes from the cabin. */
type Act = (id: ThingId, words: Nudges, breathing?: ThingId | "wire-plug") => Promise<void>;
type Destination = { chapter: Chapter; level: Promise<LevelData>; look: string; fromHall?: number; /** Only passing through, from somebody's link: it doesn't count as ridden. */ isVisit?: boolean; /** A short line of its own: one day. */ trip?: Trip & { ending: DayEnding; after: RideId | null } };
/** Seconds between two goes at a place that couldn't be fetched. */
const TRY_AGAIN_IN = 4;
/** Seconds that the view takes to go back out of the first screen, for somebody who sees it for the first time, and for anybody else. */
const COMES_OUT_IN = { first: 2.6, again: 1.5 };
/** Milliseconds: a picture that came quickly, and how long to wait for two of them. */
const SMOOTH = { frame: 50, waits: 600 };
/** Seconds until the room can be seen again, for whoever comes back into it. */
const CURTAIN_IS_UP = 0.8;
/** Seconds that the head stays with a card that has only just been hung up. */
const LOOKS_AT_STRING_FOR = 2.6;
/** Seconds that somebody has the answer to themselves, before the block for it comes down. */
const BLOCK_AFTER = 1.6;
/** What happens next, wherever that is. */
type Next =
  | { go: "back"; way: WayBack }
  /** From a link to today's box: into the room, for that alone. */
  | { go: "today" }
  | { go: "ride"; destination: Destination }
  | { go: "down"; card: CardId; back: WayBack };
/** Seconds of nothing but errors, after which a place is left. */
const BROKEN_FOR = 1;
/** Goes at a place before the page itself is asked for again. */
const TRIES = 3;
/** Seconds until somebody is told that it is still loading, and that they get to read why the page begins again. */
const SLOW_AFTER = 5;
const READS_IT_IN = 2.5;
const HOME: Next = { go: "back", way: { to: "room", beside: null } };

const wait = (seconds: number) => new Promise<void>((done) => setTimeout(done, seconds * 1000));
const query = new URLSearchParams(location.search);

/** Who is where, and what happens next. */
export class Game {
  private readonly services: Services;
  private place: Place | null = null;
  /** Plays by itself, for tests: `?autopilot`. */
  readonly autopilot = query.has("autopilot");
  private readonly tempo = Number(query.get("tempo") ?? 1);
  /** For when nothing else can be drawn. */
  private readonly caption = document.querySelector<HTMLElement>("#caption")!;
  private last = 0;
  /** An answer that came in while the player was somewhere else. */
  private lateAnswer: Line[] = [];
  /** Hangs before the picture until there is one. */
  private readonly curtain: Curtain;
  /** Pictures of a new place that are still to be drawn behind it. */
  private unseen = 0;
  private onSeen: (() => void) | null = null;
  private readonly onFirstFrame: () => void;
  /** The first screen, for as long as nobody has seen anything else. */
  private desktop: Desktop | null;
  private readonly isBack: boolean;
  private hasBegun = false;
  /** Resolves once the eye rests where it belongs, and somebody can speak. */
  private arrival = Promise.resolve();
  /** Said once whoever is being sent back has got there. */
  private welcome: Line[] = [];
  /** Hangs on the string for the first time the next time that anybody is in the room. */
  private newCard: CardId | null = null;
  /** Somebody draws it while everything is still coming down. */
  private drawing: { card: CardId; note: Promise<FoldedNote> } | null = null;
  /** Open before the cloth. */
  private note: FoldedNote | null = null;
  /** Written over the cloth. */
  private onCloth: string | null = null;
  /** The ride of the story that somebody is on. Null anywhere else. */
  private way: string | null = null;
  /** Seconds that every picture has gone wrong. */
  private brokenFor = 0;
  private hasBroken = false;
  private leaveBroken: () => void = () => {};
  /** Looks on while somebody rides. */
  private noticing: Noticing | null = null;

  constructor(services: Services, { desktop, isBack, onFirstFrame }: Pick<WayIn, "desktop" | "isBack" | "onFirstFrame">) {
    this.services = services;
    this.desktop = desktop;
    this.isBack = isBack;
    this.onFirstFrame = onFirstFrame;
    this.curtain = new Curtain();
    this.curtain.onLanded = () => services.audio.thump();
    const { audio, gfx, talk, save, cueCard } = services;
    const wake = () => void audio.context.resume();
    // Safari lets a finger make sound only when it is lifted.
    for (const kind of ["pointerdown", "pointerup", "keydown"]) addEventListener(kind, wake);
    gfx.onGone = () => this.pictureIsGone();
    talk.onSaying = (saying) => cueCard.say(save.data.cueCard ? saying : null);
    document.addEventListener("visibilitychange", () => {
      if (document.hidden && this.place instanceof Ride && !this.autopilot) this.place.pause();
    });
  }

  // ---- The loop ----

  frame(now: number): void {
    requestAnimationFrame((next) => this.frame(next));
    const dt = clamp((now - this.last) / 1000, 0, 0.05) * this.tempo;
    this.last = now;
    let isWhole = true;
    // What has broken in one place must not take the picture with it, nor the way out.
    for (const part of [() => this.step(dt), () => this.draw(dt)]) {
      try {
        part();
      } catch (error) {
        if (isWhole && this.brokenFor === 0) console.error("Something in this place broke.", error);
        isWhole = false;
        this.services.input.endFrame();
      }
    }
    const before = this.brokenFor;
    this.brokenFor = isWhole ? 0 : before + Math.max(dt, 1e-3);
    if (before < BROKEN_FOR && this.brokenFor >= BROKEN_FOR) this.leaveBroken();
  }
  private draw(dt: number): void {
    const { gfx } = this.services;
    if (this.place && (!this.curtain.covers || this.unseen > 0)) {
      gfx.render(dt);
      this.place.afterPicture?.(dt);
      if (this.unseen > 0 && --this.unseen === 0) this.onSeen?.();
    }
    this.curtain.render(gfx.renderer);
  }
  /** Moves the world on. Long steps are cut up, so a slow machine plays the same game. */
  step(dt: number): void {
    const { audio, input, gfx, talk, cueCard } = this.services;
    // A finger on the card has read it. Nothing behind it is touched as well.
    if (input.justPressed("press") && talk.busy && cueCard.isUnder(input.finger)) {
      talk.skip();
      input.releaseAll();
      input.endFrame();
    }
    for (let left = dt; left > 1e-6; ) {
      const slice = Math.min(left, 1 / 30);
      left -= slice;
      if (this.autopilot) this.play(slice);
      input.steer(slice);
      gfx.advance(slice);
      this.curtain.update(slice);
      // Nobody speaks from behind the first screen.
      if (!this.desktop && !(this.place instanceof Ride && this.place.braked)) talk.update(slice);
      this.place?.update(slice);
      this.noticing?.update(slice);
      // On a line there is always something in the lap of whoever rides, and only a roof overhead.
      cueCard.update(slice, gfx.camera, input.size, { focus: gfx.focus, from: this.place instanceof Ride ? "above" : "below", isPaused: this.place instanceof Ride && this.place.braked });
      input.endFrame();
    }
    this.keepWay();
    if (audio.context.state === "running") audio.update();
  }

  /** Whoever closes the page on a ride goes on from about there. */
  private keepWay(): void {
    const { place, way, services: { save } } = this;
    if (!way || !(place instanceof Ride) || save.data.onTheWay?.hall === place.hallIndex) return;
    save.data.onTheWay = { to: "ride", ride: way, hall: place.hallIndex };
    save.write();
  }
  /** The graphics card has been taken away, as phones do with a page that was put aside. Everything on it is gone, so the page starts again, and goes on from where they were. */
  private pictureIsGone(): void {
    const { place, services: { audio } } = this;
    if (place instanceof Ride) place.pause();
    void audio.context.suspend();
    this.sayOnCloth(PICTURE_IS_GONE);
    const again = () => (document.hidden ? document.addEventListener("visibilitychange", again, { once: true }) : location.reload());
    setTimeout(again, READS_IT_IN * 1000);
  }

  /** From one place to another, behind a curtain that stays down until the new one has been drawn. */
  private async goTo<T extends Place>(load: () => Promise<T>): Promise<T> {
    const { gfx, talk } = this.services;
    talk.hush();
    if (!this.curtain.covers) await this.curtain.close();
    const { place: before } = this;
    // First, so that one that can't be cleared away isn't in the way for ever.
    this.place = null;
    before?.dispose();
    gfx.cut(0);
    const place = await this.whileLoading(load());
    // A ride has done this by itself.
    if (!(place instanceof Ride)) {
      place.scene.add(this.services.cueCard.group);
      this.desktop?.reached("room");
      if (this.desktop && place instanceof Cabin) place.showDesktop(this.desktop.lastPicture);
      await gfx.prepare(place.scene);
    }
    this.desktop?.reached("paint");
    // Getting ready draws onto the screen, in black.
    this.curtain.render(gfx.renderer);
    this.place = place;
    gfx.setScene(place.scene, gfx.exposure);
    gfx.cut(1);
    // The first picture may still be missing what is only made when it is needed.
    this.unseen = 2;
    await new Promise<void>((done) => (this.onSeen = done));
    this.sayOnCloth(null);
    if (this.desktop) await this.comeFrom(this.desktop, place);
    else void this.curtain.open();
    this.desktop = null;
    this.begin();
    // They have got away from the card. Before that, somebody who comes back comes back to it.
    const { save } = this.services;
    if (save.data.showing) {
      save.data.showing = null;
      save.write();
    }
    return place;
  }

  /** There is something to see, for the first time. */
  private begin(): void {
    if (!this.hasBegun) this.onFirstFrame();
    this.hasBegun = true;
  }
  /** The first screen hands over. In the room it is on the desk, so the view goes back out of it. */
  private async comeFrom(desktop: Desktop, place: Place): Promise<void> {
    const { gfx } = this.services;
    const isInRoom = place instanceof Cabin && !place.dark;
    if (!isInRoom || gfx.reducedMotion) {
      desktop.reached("frames");
      await desktop.settle();
      void this.curtain.open(isInRoom ? 0 : undefined);
      this.arrival = desktop.fade();
      return;
    }
    // The window may have changed its shape since.
    place.showDesktop(desktop.lastPicture);
    place.standAtGlass();
    void this.curtain.open(0);
    desktop.reached("frames");
    await Promise.all([desktop.settle(), this.isSmooth()]);
    this.arrival = place.comeOut(this.isBack ? COMES_OUT_IN.again : COMES_OUT_IN.first, (corners, opacity) => desktop.hangOn(corners, opacity)).then(() => desktop.leave());
  }
  /** Resolves once two pictures in a row came quickly, or it is no use waiting. */
  private async isSmooth(): Promise<void> {
    const nextFrame = () => new Promise<number>((done) => requestAnimationFrame(done));
    const began = await nextFrame();
    let quick = 0;
    for (let before = began; quick < 2 && before - began < SMOOTH.waits; ) {
      const now = await nextFrame();
      quick = now - before < SMOOTH.frame ? quick + 1 : 0;
      before = now;
    }
  }

  // ---- The story ----

  async start(): Promise<never> {
    let next: Next | null = null;
    let tries = 0;
    for (;;) {
      const broken = new Promise<Next>((done) => (this.leaveBroken = () => done(this.comeHomeFromBroken())));
      try {
        next = await Promise.race([next ? this.follow(next) : this.beginning(), broken]);
        tries = 0;
      } catch (error) {
        console.error("The next place didn't load. Trying again.", error);
        this.sayOnCloth(LINE_IS_DOWN);
        await wait(TRY_AGAIN_IN);
        // Some browsers never ask again for a script that they couldn't fetch once, and a newer build may have taken it away. Only a new page asks.
        if (++tries >= TRIES && (await isPageReachable())) location.reload();
      }
    }
  }
  /** Into the room, whatever it was. Twice is once too often: then the whole page begins again. */
  private comeHomeFromBroken(): Next {
    if (this.hasBroken) location.reload();
    this.hasBroken = true;
    this.noticing = this.autoCabin = null;
    this.services.input.onKey = null;
    this.endWay();
    return HOME;
  }
  /** There is nothing to see in the meantime, so this is said on an empty picture. */
  private sayOnCloth(words: string | null): void {
    if (this.onCloth === words) return;
    this.onCloth = words;
    this.desktop?.sayInstead(words === LINE_IS_DOWN ? DESKTOP.lineIsDown : null);
    this.caption.textContent = words ?? "";
    if (words) document.querySelector("#spoken")!.append(Object.assign(document.createElement("p"), { textContent: words }));
  }
  /** Says so if it takes long. The first screen has words of its own for that. */
  private async whileLoading<T>(work: Promise<T>): Promise<T> {
    const slow = setTimeout(() => !this.desktop && !this.onCloth && this.sayOnCloth(STILL_LOADING), SLOW_AFTER * 1000);
    try {
      return await work;
    } finally {
      clearTimeout(slow);
    }
  }
  /** Where somebody comes in: to the card they were looking at, to where a link leads, or by the ordinary way. */
  private async beginning(): Promise<Next> {
    const { together, save } = this.services;
    const { showing } = save.data;
    if (showing) return { go: "down", ...showing };
    if (isForToday(location.search, location.pathname) && !this.autopilot) return { go: "today" };
    const day = dayFrom(location.search);
    const trip = day && (await this.dayTrip(day, true));
    if (trip) return { go: "ride", destination: trip };
    if (day) this.welcome = DAY_LINES.lost;
    const visit = together.firstVisit(save.data.completed);
    if (visit) return { go: "ride", destination: this.visitTo(visit) };
    const { arrivedFrom } = together;
    const fork = arrivedFrom && arrivedFrom in FORKS ? FORKS[arrivedFrom as CardId] : null;
    together.arrivedFrom = null;
    if (fork && "room" in fork && !this.autopilot) return { go: "back", way: { to: "room", beside: fork.room, isVisit: true } };
    const { onTheWay } = save.data;
    if (onTheWay && !this.autopilot) return { go: "back", way: { ...onTheWay, hall: beforeHall(onTheWay.hall) } };
    // The page was closed between the last station and the last card.
    if (save.data.finished && !save.data.cards.includes("stayed-up")) return { go: "down", card: "stayed-up", back: { to: "room", beside: null } };
    return HOME;
  }
  private async follow(next: Next): Promise<Next> {
    if (next.go === "ride") return this.ride(next.destination);
    if (next.go === "down") return this.fallDown(next);
    if (next.go === "today") return this.visitCabin({ to: "room", beside: null, isVisit: true }, true);
    const { way } = next;
    return way.to === "ride" ? { go: "ride", destination: this.wayBackOnto(way) } : this.visitCabin(way);
  }
  private wayBackOnto({ ride, hall, isVisit }: Extract<WayBack, { to: "ride" }>): Destination {
    const chapter = CHAPTERS.find(({ id }) => id === (ride === "morning" ? "head" : ride))!;
    return { chapter, level: this.services.backend.level(chapter.id), look: ride, fromHall: hall, ...(isVisit && { isVisit }) };
  }
  private get marked(): Marked {
    return scoreOf(deedsOf(this.services.save.data));
  }

  /** Theirs from the moment that it starts to fall, whether or not they stay to see it. */
  private record(card: CardId, back: WayBack): void {
    const { save } = this.services;
    const { data } = save;
    if (!data.cards.includes(card)) {
      data.cards.push(card);
      this.newCard = card;
      measure({ what: "got-card", card });
    }
    data.showing = { card, back };
    save.write();
  }
  /** It starts to fall. */
  private falls(card: CardId, back: WayBack): void {
    const isOwned = this.services.save.data.cards.includes(card);
    this.record(card, back);
    this.drawing = { card, note: this.drawNote(card, back, isOwned) };
  }
  private drawNote(card: CardId, back: WayBack, isOwned: boolean): Promise<FoldedNote> {
    const { together, audio, save } = this.services;
    const show: WayOn = { way: "show", text: WAYS_BACK.show };
    const goBack: WayOn = { way: "back", text: card === "stayed-up" ? WAYS_BACK.backToTheRoom : WAYS_BACK.back };
    const again: WayOn = { way: "again", text: WAYS_BACK.again };
    // Whoever only visits, from a link or off the string, has a story of their own that hasn't been touched: there is nothing to give up.
    const isVisitor = "isVisit" in back && back.isVisit === true;
    const home: WayOn = { way: "home", text: save.started ? WAYS_BACK.backToTheRoom : WAYS_BACK.railway };
    const ways = isVisitor ? [home, show, goBack] : card === "stayed-up" ? [show, goBack, again] : [goBack, show, again];
    return FoldedNote.draw({ card, score: this.marked, found: [...save.data.cards], isOwned, ways, url: together.cardLink(card), audio });
  }
  /** Nothing of the last story reaches into the new one. */
  private startAgain(): void {
    const { save, backend } = this.services;
    backend.run?.stop();
    [this.lateAnswer, this.welcome, this.newCard] = [[], [], null];
    save.startAgain();
  }

  /** The cloth comes down, and somebody pushes a note about it in under the hem. Every ending goes through here, the good one too. */
  private async fallDown({ card, back }: Extract<Next, { go: "down" }>): Promise<Next> {
    const { audio, talk } = this.services;
    const isUp = card === "stayed-up";
    talk.hush();
    // Nobody saw it fall when the page was closed in the meantime, and somebody may have walked away from another fall.
    if (this.drawing?.card !== card) this.falls(card, back);
    if (this.curtain.covers) this.curtain.isDark = !isUp;
    else if (isUp) await this.curtain.close();
    else {
      audio.creak(0.5);
      await this.curtain.fall();
    }
    this.place?.dispose();
    this.place = null;
    audio.setWind(0);
    // Also when the page was closed in the middle of it.
    if (!this.heard("on-the-string")) this.newCard = card;
    audio.play(isUp ? "bright" : "cabin");
    audio.gateMusic(isUp ? 0.8 : 0.25, 1);
    this.services.voices.prepare("cabin", "collapse");
    const { drawing } = this;
    this.drawing = null;
    const note = await drawing!.note;
    this.sayOnCloth(null);
    const { desktop } = this;
    this.desktop = null;
    if (desktop) {
      desktop.reached("frames");
      await desktop.settle();
      this.arrival = desktop.fade();
    }
    this.begin();
    this.note = note;
    const chosen = await note.open();
    this.note = null;
    if (chosen === "again") {
      this.startAgain();
      return HOME;
    }
    if (chosen === "home") return HOME;
    if (!isUp && back.to !== "wall" && !this.isBeforeFirstCall(back)) {
      this.welcome = this.heard("back-up") ? FELL : [...FELL, ...BACK_UP];
      this.remember("back-up");
    }
    return { go: "back", way: back };
  }
  /** Eight halls of one day, or of the one next to it if it isn't on the tape. Null if the tape can't be fetched. `isSent`: it came with a friend's link. */
  private async dayTrip(asked: string, isSent = false): Promise<Destination | null> {
    const { together, save } = this.services;
    let found: AnyDay | null = null;
    let { day, miss }: ReturnType<typeof nearestOnTape> = { day: asked, miss: null };
    try {
      ({ day, miss } = nearestOnTape(asked, await loadCalendar()));
      found = await loadDay(day);
    } catch (error) {
      console.warn("That day didn't load.", error);
    }
    if (!found) return null;
    const { level } = found;
    const ride = famousRide(day);
    const fact = bestFactOf(found);
    const ending = new DayEnding({ date: inWords(day), fact, isFamous: ride !== null, isSomebodyElses: isSent, farewell: farewellFor(day, isSent), send: () => together.sendDay(day, fact) });
    const teaches = isSent && !save.started;
    const lesson = teaches ? LAMP_LESSON : null;
    const chapter: Chapter = { id: "dyor", number: 99, title: inWords(day), era: "", chainId: 1, fromBlock: level.blocks[0]!.number, blocks: level.blocks.length, seedWords: [], question: null };
    return { chapter, level: Promise.resolve(level), look: "day", isVisit: true, trip: { ...dressOf(day), lines: linesFor(found, { miss, lesson }), notes: notesFor(found), way: DAY_WAY, ending, after: ride, teaches } };
  }
  private visitTo({ ride, hall }: Visit): Destination {
    const chapter = CHAPTERS.find(({ id }) => id === (ride === "morning" ? "head" : ride))!;
    return { chapter, level: this.services.backend.level(chapter.id), look: ride, fromHall: hall, isVisit: true };
  }
  private get next(): Chapter | undefined {
    return CHAPTERS.find(({ id }) => !this.services.save.data.completed.includes(id));
  }
  private get words(): string[] {
    return CHAPTERS.filter(({ id }) => this.services.save.data.completed.includes(id)).flatMap(({ seedWords }) => seedWords);
  }
  /** Chapters in which the player lent a hand. A job is named after its chapter first: `dao-lever`. */
  private get earned(): Set<ChapterId> {
    return new Set(this.services.save.data.byHand.map((job) => job.split("-")[0] as ChapterId));
  }
  /** What rode home last and isn't on its shelf yet. */
  private get freshKeepsake(): ChapterId | null {
    const { keepsakes } = this.services.save.data;
    return [...this.earned].find((id) => KEEPSAKES[id] && !keepsakes.includes(id)) ?? null;
  }
  /** What the exercise book has in it so far. */
  private get pages(): PageId[] {
    const { completed, finished } = this.services.save.data;
    return [...(completed as PageId[]).filter((id) => PAGES[id]), ...(finished ? ["morning" as const] : [])];
  }
  private isReady(chapter: Chapter): boolean {
    return !chapter.question || this.services.save.data.answered.includes(chapter.id);
  }
  /** What Quorum has to go on. Null once it has been torn up. */
  private get noticed(): Noticed | null {
    const { data } = this.services.save;
    if (this.heard(PAPER_TORN)) return null;
    return (data.noticed ??= nothingNoticed(data.read === 0 && data.halls === 0));
  }
  private heard(scene: string): boolean {
    return this.services.save.data.heard.includes(scene);
  }
  private remember(scene: string): void {
    if (this.heard(scene)) return;
    this.services.save.data.heard.push(scene);
    this.services.save.write();
  }

  /** Back from the first fall of all, and nobody has told them anything yet. */
  private isBeforeFirstCall(way: WayBack): boolean {
    return way.to === "room" && way.beside === "tin" && !way.isVisit && this.next?.id === "genesis" && !this.heard("brief-genesis");
  }

  private async visitCabin(way: Exclude<WayBack, { to: "ride" }>, isToday = false): Promise<Next> {
    const { save, audio, talk, backend, voices } = this.services;
    const { data } = save;
    const { next } = this;
    const progress = data.completed.length;
    const dark = !isToday && next?.id === "locks" && !this.heard("zero");
    const morning = !isToday && !next && !data.finished;
    const beside = way.to === "room" ? way.beside : null;
    const isVisitor = way.to === "room" && way.isVisit === true;
    /** What can bring the room down now. Never while something is being told, in the dark, or on the last morning. */
    const tempts = new Set<CardId>(dark || morning ? [] : ["tin", ...(data.completed.includes("dao") || data.cards.includes("rubber") ? ["rubber" as const] : [])]);
    if (beside) tempts.add(beside);
    // Whoever has got the card already only wants to go on.
    const sentFor = isVisitor && beside && !data.cards.includes(beside) ? beside : null;
    let leave!: (next: Next) => void;
    const destination = new Promise<Next>((done) => (leave = done));
    const to = (chapter: Chapter, look: string = chapter.id) => leave({ go: "ride", destination: { chapter, level: backend.level(chapter.id), look } });
    let typed: (() => void) | null = null;

    voices.prepare("cabin", "collapse", ...(next ? [next.id] : ["morning"]), ...(dark ? ["zero"] : []));
    const cabin = await this.goTo(() =>
      Cabin.load(this.services, { completed: data.completed, progress, words: this.words, slips: progress, mood: dark ? "dark" : morning || data.finished ? "morning" : "ordinary", isOver: !next && data.finished, kept: new Set(data.keepsakes as ChapterId[]), fresh: this.freshKeepsake, leadsTo: next ?? null, asks: !isToday && next?.question && !this.isReady(next) ? next : null, pages: this.pages, oddOnes: data.oddOnes, hasNewPage: next !== undefined && !this.heard(`brief-${next.id}`) && progress > 0, cards: data.cards, tempts, sentFor, isAfterTin: this.newCard === "tin" && beside === "tin", hasTodaysBox: isToday || (progress > 0 && !dark && !morning && !isVisitor), hasBlanket: data.completed.includes("dao") && !dark && !morning && !isVisitor, hasPhoneBook: progress > 0 && !dark && !morning && !isVisitor, score: this.marked }, {
        ride: (ride) => to(CHAPTERS.find(({ id }) => id === (ride === "morning" ? "head" : ride))!, ride),
        rideDay: async (day) => {
          const destination = await this.dayTrip(day);
          if (destination) leave({ go: "ride", destination });
          return destination !== null;
        },
        rideResearch: (found, run) => leave({ go: "ride", destination: this.research(found, run) }),
        startAgain: () => {
          this.startAgain();
          leave(HOME);
        },
        typePhrase: () => typed?.(),
        answered: (chapter, run, isRight, picks) => void this.answered(cabin, chapter, run, isRight, picks),
      }),
    );
    cabin.onKept = (id) => {
      data.keepsakes.push(id);
      save.write();
    };
    cabin.onPage = (id) => {
      if (!talk.busy) void talk.say([["gm9", PAGES[id]!.so]]);
    };
    /** Whoever pulls it later on hasn't been told anything about it. */
    let hasOfferedTin = false;
    cabin.onWarned = (card) => {
      talk.hush();
      void talk.say([hasOfferedTin || card !== "tin" ? TEMPTED[card].once : TEMPTED.tin.offer]);
    };
    cabin.onIdle = (card) => {
      if (card === "tin" && !talk.busy) void talk.say([TEMPTED.tin.idle]);
    };
    const backBeside = (card: "tin" | "rubber"): WayBack => ({ to: "room", beside: card, ...(isVisitor && { isVisit: true }) });
    let hasLeft = false;
    void destination.then(() => (hasLeft = true));
    /** Nobody goes on telling a story in a room that has been left: then the next step never comes. */
    const here = <T>(step: Promise<T>): Promise<T> => step.then((value) => (hasLeft ? new Promise<never>(() => {}) : value));
    cabin.onFalling = (card) => {
      hasLeft = true;
      this.falls(card, backBeside(card));
    };
    cabin.onCollapse = (card) => leave({ go: "down", card, back: backBeside(card) });
    cabin.onGoBackTo = (fork) => leave({ go: "back", way: fork });
    audio.play(dark ? "uneasy" : progress >= 9 && next ? "uneasy" : "cabin");
    audio.gateMusic(dark ? 0 : 1, 2);
    // Birds on the way out of the first screen, and the telephone once they have come to rest.
    await this.arrival;

    /** What touching a thing does now, on top of what it always does. */
    const wanted = new Map<string, () => void>();
    const touched = (id: ThingId, breathing: Parameters<Cabin["suggest"]>[0] = id) =>
      new Promise<void>((done) => {
        cabin.suggest(breathing);
        wanted.set(id, () => {
          cabin.suggest(null);
          wanted.delete(id);
          done();
        });
      });
    /** Waits for one thing, and helps whoever doesn't find it. */
    const act: Act = (id, words, breathing = id) => {
      let isDone = false;
      const done = touched(id, breathing).then(() => void (isDone = true));
      void nudge({ words, talk, stir: () => cabin.stir(breathing), isOver: () => isDone || this.place !== cabin, wait });
      return here(done);
    };
    cabin.onTouch = (id) => {
      if (id === "toy") return cabin.holdToy();
      if (id === "today") return void cabin.holdToday();
      if (id === "days") {
        cabin.openBlanket();
        if (this.heard("blanket")) return;
        this.remember("blanket");
        return void talk.say([BLANKET.seen]);
      }
      const waiting = wanted.get(id);
      if (waiting) return waiting();
      // Whoever is speaking speaks out of these two.
      if ((id === "tin" || id === "phone") && talk.busy) return talk.skip();
      if (isVisitor && (id === "door" || id === "phone" || id === "terminal")) {
        if (isToday) leaveTodaysPage();
        return void cabin.openDoor().then(() => leave(HOME));
      }
      if (id === "door") {
        if (!cabin.unlocked) {
          cabin.rattleDoor();
          audio.denied();
          if (next && !this.isReady(next) && !talk.busy) void talk.say([cabin.ringing ? LOCKED.ringing : LOCKED.asked]);
          return;
        }
        if (next && this.isReady(next)) return void cabin.openDoor().then(() => to(next));
        if (morning) return void cabin.openDoor().then(() => to(CHAPTERS.find((chapter) => chapter.id === "head")!, "morning"));
        return cabin.openBook();
      }
      if (id === "terminal") {
        if (cabin.console.page === "wall" || cabin.console.page === "phrase") return cabin.sit();
        cabin.console.open("menu");
        return cabin.sit();
      }
      if (id === "plug") {
        const { live, canBeLive, reason } = backend.access;
        if (live || canBeLive) {
          backend.live = !live;
          return audio.clunk(0.6);
        }
        if (reason) cabin.printer.print("WALL", reason);
      }
      const looks = LOOK[id === "lamp" || id === "plates" || id === "phone" ? "" : id];
      const line = looks?.filter(({ from }) => progress >= from).at(-1)?.line;
      if (line && !talk.busy) void talk.say([line]);
    };
    this.autoCabin = { cabin, next: next ?? null, wanted };

    const say = (lines: Line[]) => here(talk.say(lines));
    const pause = (seconds: number) => here(wait(seconds));
    /** Everything that is told here. It holds nobody: they may walk on in the middle of it. */
    const tell = async (): Promise<Next | null> => {
      const { newCard } = this;
      if (newCard && !dark && !morning && !this.autopilot) {
        this.newCard = null;
        const isAfterTheTin = this.isBeforeFirstCall(way);
        if (isAfterTheTin) {
          // It stands again, with everything on it. Only then the string.
          cabin.lookAt("tin");
          await pause(CURTAIN_IS_UP);
          await here(cabin.whenStraight());
          await say([AFTER_THE_TIN.back]);
        }
        cabin.showOnString(newCard);
        const isFirst = !this.heard("on-the-string");
        this.remember("on-the-string");
        const seen = pause(LOOKS_AT_STRING_FOR);
        if (isFirst) await say([...this.takeWelcome(), ...(isAfterTheTin ? [AFTER_THE_TIN.card] : ON_THE_STRING)]);
        await seen;
      }
      if (isVisitor) {
        cabin.unlocked = true;
        cabin.suggest(sentFor === "tin" ? "biscuits" : (sentFor ?? (cabin.isBoxWaiting ? "today" : "door")));
        cabin.onTodayPutDown = (isAnswered) => cabin.suggest(isAnswered ? "door" : "today");
        const warning = sentFor && [TEMPTED[sentFor].offer];
        hasOfferedTin = sentFor === "tin";
        void wait(1.2).then(() => (this.place === cabin ? talk.say([...this.takeWelcome(), ...(warning ?? [])]) : undefined));
        cabin.isTold = true;
        return null;
      }
      if (cabin.dark && (await darkStory({ services: this.services, cabin, room: cabin.dark, words: this.words, isAtTheWall: way.to === "wall", act, onTyped: (resolver) => (typed = resolver), heard: (scene) => this.heard(scene), remember: (scene) => this.remember(scene) })) === "typed") {
        await cabin.packAway();
        this.autoCabin = null;
        return { go: "down", card: "words", back: { to: "wall" } };
      }
      if (morning) {
        await this.morning(cabin, { act, say, pause });
        cabin.isTold = true;
        return null;
      }
      if (!next) {
        cabin.unlocked = true;
        cabin.suggest("book");
        audio.play("bright");
        if (beside) cabin.lookAt(beside);
        void talk.say(this.takeWelcome());
        cabin.isTold = true;
        return null;
      }

      const scene = `brief-${next.id}`;
      /** From here on there is something to do, whoever is still speaking. */
      const ask = () => {
        const isReady = this.isReady(next);
        if (isReady) cabin.unlocked = true;
        cabin.isAsked = !isReady;
        cabin.suggest(isReady ? "door" : "toy");
      };
      if (this.heard(scene)) void talk.say(this.takeWelcome());
      else if (next.id === "genesis") {
        const isNew = !this.isBack && !this.heard("wake") && data.cards.length === 0 && !this.autopilot;
        void (async () => {
          hasOfferedTin = isNew;
          if (isNew) await offerTin({ room: cabin, talk, hasLeft: () => hasLeft, wait });
          if (hasLeft) return;
          this.remember("wake");
          const pickedUp = () => act("phone", UNANSWERED).then(() => void (cabin.isTinOffered = false));
          if (!(await firstCall({ room: cabin, talk, audio, pickedUp, hasLeft: () => hasLeft, wait }))) return;
          this.remember(scene);
          cabin.isTold = true;
        })();
        return null;
      } else {
        await pause(1.2);
        if (progress > 0) {
          cabin.printer.print("INES", next.id === "head" ? "Thu. did it arrive?" : "Tue. did it arrive?");
          await pause(1.4);
        }
        const fresh = this.pages.at(-1);
        if (fresh && !this.autopilot) {
          // The page is up, and it is about to be named: not the moment for its sentence as well.
          const { onPage } = cabin;
          cabin.onPage = null;
          await cabin.showNewPage();
          await say([grownUpWord(fresh)]);
          await pause(1.5);
          cabin.onPage = onPage;
          cabin.putBookDown();
          while (cabin.isReadingBook) await pause(0.2);
        }
        await say([...(next.id === "dao" ? FIRST_SLIP : []), ...STORY[next.id].debrief, ...(next.id === "kitties" ? [TEMPTED.rubber.offer] : [])]);
        const { briefing } = STORY[next.id];
        // They have only just hung up on somebody.
        if (!dark && briefing.length > 0) {
          cabin.ringing = true;
          await act("phone", UNANSWERED);
          cabin.ringing = false;
          talk.hush();
          audio.pickUp();
          cabin.isAnswered = true;
        }
        ask();
        void (async () => {
          await pause(0.5);
          if (this.place !== cabin) return;
          // Whoever has the answer already needn't be asked.
          if (!next.question || !this.isReady(next)) await say(briefing);
          if (this.place !== cabin) return;
          cabin.isAnswered = false;
          this.remember(scene);
          cabin.isTold = true;
        })();
        return null;
      }
      ask();
      if (beside) cabin.lookAt(beside);
      cabin.isTold = true;
      return null;
    };
    const fallen = await Promise.race([tell(), destination.then(() => null)]);
    return fallen ?? this.whereTo(destination);
  }
  private takeWelcome(): Line[] {
    const { welcome } = this;
    this.welcome = [];
    return welcome;
  }
  private async whereTo(destination: Promise<Next>): Promise<Next> {
    const chosen = await destination;
    this.autoCabin = null;
    this.services.input.onKey = null;
    // A fall brings its own cloth.
    if (chosen.go !== "down") await this.curtain.close(0.6);
    return chosen;
  }

  private async answered(cabin: Cabin, chapter: Chapter, run: IndexerRun, isRight: boolean, picks: ToyPicks): Promise<void> {
    const { save, talk, audio, backend } = this.services;
    save.data.eventsIndexed += run.progress.events;
    save.write();
    if (run.progress.status === "failed") return audio.denied();
    // Whoever is still telling them the question has been overtaken.
    if (this.place === cabin) talk.hush();
    const { measure } = run.spec;
    const answer = formatAnswer(run.progress.answer, measure.kind === "sum" ? measure.decimals : 0);
    const story = STORY[chapter.id];
    if (!isRight) {
      const { noticed } = this;
      if (noticed) Object.assign(noticed, { wrongs: noticed.wrongs + 1, wrong: wrongAnswer(chapter, picks) });
      save.write();
      const { answer: right } = chapter.question!;
      const onlyMeasure = picks.contract === right.contract && picks.event === right.event;
      const line = onlyMeasure ? story.wrong["measure"] : wrongLine(chapter.id, picks);
      if (line) await talk.say([fill(line, answer)]);
      return;
    }
    audio.confirm();
    if (!save.data.answered.includes(chapter.id)) save.data.answered.push(chapter.id);
    save.write();
    const lines = story.right.map((line) => fill(line, answer));
    if (this.place !== cabin) {
      this.lateAnswer = lines;
      return;
    }
    cabin.finishToy(run);
    cabin.unlocked = true;
    cabin.suggest(null);
    audio.clunk(0.7);
    const told = talk.say(lines);
    const piece = PIECES[chapter.id];
    if (piece) void wait(BLOCK_AFTER).then(() => cabin.dropPiece(piece.name));
    await cabin.whenBackInRoom();
    if (this.place !== cabin) return;
    cabin.suggest("door");
    // The same machine with the block in it, so that the ride is furnished with what theirs found.
    if (piece) void backend.head().then((head) => backend.deploy(specFor(chapter, picks, head, true))).catch((error) => console.warn("The piece stays the recorded one.", error));
    await told;
  }

  private endWay(): void {
    const { save } = this.services;
    this.way = null;
    if (!save.data.onTheWay) return;
    save.data.onTheWay = null;
    save.write();
  }
  private research(found: Research, run: IndexerRun): Destination {
    const { save } = this.services;
    save.data.hasAsked = true;
    save.write();
    const decimals = run.spec.measure.kind === "sum" ? run.spec.measure.decimals : 0;
    run.whenSettled(() => {
      this.lateAnswer = STORY.dyor.right.map((line) => fill(line, formatAnswer(run.progress.answer, decimals)));
    });
    const chapter: Chapter = {
      id: "dyor", number: 99, title: found.name, era: found.level.chainName, chainId: found.chainId,
      fromBlock: found.level.blocks[0]!.number, blocks: found.level.blocks.length, seedWords: [], question: null,
    };
    return { chapter, level: Promise.resolve(found.level), look: "dyor" };
  }

  private async ride({ chapter, level, look, fromHall, isVisit = false, trip }: Destination): Promise<Next> {
    const { save, talk, together } = this.services;
    let source: LevelData;
    try {
      source = await this.whileLoading(level);
    } catch (error) {
      console.error("That part didn't load. Here's a recording.", error);
      source = await this.whileLoading(download(`./data/level-${chapter.id}.json`).then((response) => response.json()));
    }
    if (look === "morning") source = { ...source, blocks: source.blocks.slice(-20) };
    const ride = await this.goTo(() => Ride.load(this.services, chapter, source, look, trip));
    if (fromHall) ride.skipTo(fromHall);
    ride.hasBeenOutside = isVisit && save.data.cards.includes("stayed-up");
    const waiting = [...this.takeWelcome(), ...this.lateAnswer.splice(0)];
    if (waiting.length) void talk.say(waiting);
    const backHere = (): WayBack => ({ to: "ride", ride: look, hall: beforeHall(ride.hallIndex), ...(isVisit && { isVisit }) });
    ride.onFalling = (card) => this.falls(card, backHere());
    if (this.noticed && !isVisit) this.noticing = new Noticing(save.data, ride);
    this.way = isVisit || chapter.id === "dyor" ? null : look;
    const result = await new Promise<Ride["result"] | CardId | null>((done) => {
      ride.onDone = done;
      ride.onQuit = () => done(null);
      ride.onCollapse = done;
    });
    this.noticing = null;
    this.endWay();
    if (typeof result === "string") return { go: "down", card: result, back: backHere() };
    await this.curtain.close(1.1);
    if (!result) return HOME;
    const { data } = save;
    data.read += result.read;
    data.halls += result.halls;
    if (!isVisit && look === chapter.id && chapter.id !== "dyor" && !data.completed.includes(chapter.id)) data.completed.push(chapter.id);
    if (chapter.id !== "dyor") together.finished({ ride: look as RideId, byHand: this.earned.has(chapter.id), block: source.blocks.at(-1)! });
    save.write();
    if (trip) {
      const { next } = trip.ending;
      moveAddress(next.to === "another day" ? next.day : null);
      if (trip.after && next.to === "whole ride") return { go: "ride", destination: this.visitTo({ ride: trip.after, hall: 0 }) };
      if (next.to === "another day") {
        const destination = await this.dayTrip(next.day);
        if (destination) return { go: "ride", destination };
        this.welcome = DAY_LINES.lost;
      }
      return HOME;
    }
    return look === "morning" && data.finished && !isVisit ? { go: "down", card: "stayed-up", back: { to: "room", beside: null } } : HOME;
  }

  private async morning(cabin: Cabin, { act, say, pause }: { act: Act; say: (lines: Line[]) => Promise<void>; pause: (seconds: number) => Promise<void> }): Promise<void> {
    const { talk, audio } = this.services;
    audio.play("together");
    audio.gateMusic(0.6, 3);
    await pause(1.5);
    await say(MORNING.room);
    cabin.ringing = true;
    await act("phone", UNANSWERED);
    cabin.ringing = false;
    audio.pickUp();
    cabin.isAnswered = true;
    await pause(0.5);
    await say(MORNING.call);
    cabin.printer.print("VOTES", "FOR 9,207  AGAINST 1");
    await pause(1.6);
    await say(MORNING.vote);
    cabin.isAnswered = false;
    void talk.say(MORNING.lift);
    await act("tin", MORNING.nudges.tin);
    talk.hush();
    audio.scrape();
    await cabin.setGm9Down();
    await pause(0.8);
    for (const id of ["gingerbread", "card", "letter"] as const) {
      await act(id, MORNING.nudges[id]);
      talk.hush();
      const told = say(MORNING[id]);
      // It may stay up for as long as they like, or be put back while somebody still speaks.
      await Promise.all([told, cabin.lookAtOneOf(id)]);
    }
    await act("send", MORNING.nudges.send);
    cabin.pressSend();
    cabin.printer.print("TO INES", "it arrived");
    await pause(2.4);
    cabin.unlocked = true;
    cabin.suggest("door");
    void talk.say(MORNING.sent);
  }

  // ---- For tests ----

  private autoCabin: { cabin: Cabin; next: Chapter | null; wanted: Map<string, () => void> } | null = null;
  private autoIn = 0;
  private deploying = false;
  private play(dt: number): void {
    const { talk, input, backend, save } = this.services;
    talk.skip();
    if (this.note) return this.note.choose("back");
    if (this.place instanceof Ride) {
      const { place } = this;
      const { current } = place.quests;
      place.goOnFromMirror();
      if (current) return input.perform(current.step.act(), dt, place.hands);
      input.release("press");
      const target = place.nextTarget();
      if (target) {
        const point = line.toWorld(target).project(this.services.gfx.camera);
        input.aim.x = clamp(point.x, -0.95, 0.95);
        input.aim.y = clamp(point.y, -0.95, 0.95);
      } else input.aim.y = 0.05;
      if (query.has("fast") && !place.fast && place.charge > 0.5) input.press("fast");
      else input.release("fast");
      if (place.arrivedOutside && Math.random() < dt) input.press("fast");
      return;
    }
    this.autoIn -= dt;
    if (!this.autoCabin || this.autoIn > 0) return;
    this.autoIn = 0.4;
    const { cabin, next, wanted } = this.autoCabin;
    cabin.putBackInTin();
    const waiting = [...wanted.values()][0];
    if (waiting) return waiting();
    if (cabin.unlocked) {
      if (save.data.finished) document.body.dataset["finished"] = "true";
      else cabin.onTouch?.("door");
    } else if (next?.question && cabin.isAsked && !this.deploying) {
      this.deploying = true;
      const picks = next.question.answer;
      void backend.head().then(async (head) => {
        const run = await backend.deploy(specFor(next, picks, head));
        run.whenSettled(() => {
          this.deploying = false;
          void this.answered(cabin, next, run, true, picks);
        });
      });
    }
  }
  get state(): object {
    const { place, services } = this;
    return {
      place: place?.constructor.name ?? "nowhere",
      ...(place instanceof Ride ? { hall: place.hallIndex, chapter: place.chapter.id, read: place.result.read, charge: place.charge } : {}),
      completed: [...services.save.data.completed],
      run: services.backend.run?.progress.status ?? null,
    };
  }
  /** Jumps straight to a ride. */
  async jump(id: string, look = id): Promise<Ride> {
    const chapter = CHAPTERS.find((entry) => entry.id === id)!;
    const level = await this.services.backend.level(chapter.id);
    return this.goTo(() => Ride.load(this.services, chapter, look === "morning" ? { ...level, blocks: level.blocks.slice(-20) } : level, look));
  }
  get current(): Place | null {
    return this.place;
  }
  readonly shared = () => this.services;
}

/** The ride that the postcard is of, for somebody who comes back. */
function lastRidden({ completed, finished, byHand }: SaveData): Ridden | null {
  const chapter = completed.at(-1);
  return chapter ? { ride: finished ? "morning" : (chapter as RideId), byHand: byHand.some((job) => job.startsWith(`${chapter}-`)) } : null;
}

/** Never finishes, unless there is nothing to play. Then it says why. */
export async function boot({ sound, ...wayIn }: WayIn): Promise<string> {
  const canvas = document.querySelector<HTMLCanvasElement>("#game")!;
  // Lettering is drawn into textures, so the typefaces have to be here first. If they can't be, others do.
  await Promise.race([Promise.all([`600 40px ${FONTS.sign}`, `500 40px ${FONTS.sign}`, `700 40px ${FONTS.typed}`, `400 40px ${FONTS.typed}`, `500 40px ${FONTS.screen}`, `600 40px ${FONTS.screen}`, `400 40px ${FONTS.hand}`].map((font) => document.fonts.load(font))), wait(3)]).catch(() => {});
  wayIn.desktop?.reached("typefaces");
  let gfx: Gfx;
  try {
    gfx = new Gfx(canvas);
  } catch (error) {
    console.error(error);
    return "This browser can't show 3D. Try another browser.";
  }
  const save = new Save();
  const audio = new GameAudio(sound);
  const voices = new Voices(audio);
  const environment = new THREE.PMREMGenerator(gfx.renderer).fromScene(new RoomEnvironment(), 0.04).texture;
  if (wayIn.isFromTheStart) save.startAgain();
  const cueCard = new CueCard({ isStill: false });
  applySettings({ gfx, audio, cueCard, save }, save.data);
  const quality = query.get("quality");
  if (quality === "low" || quality === "medium" || quality === "high") gfx.choose(quality);
  const backend = await Backend.connect();
  const game = new Game({ gfx, input: new Input(canvas), audio, cueCard, voices, talk: new Talk(voices), backend, together: new Together({ ridden: lastRidden(save.data) }), save, environment }, wayIn);
  Object.assign(window, { game });
  if (import.meta.env.MODE === "whole") (await import("../test/whole/probe.ts")).openProbe(game, game.shared());
  requestAnimationFrame((now) => game.frame(now));
  return game.start();
}
