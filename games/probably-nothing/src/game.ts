import * as THREE from "three";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { CHAPTERS, specFor, type Chapter } from "../shared/chapters.ts";
import type { LevelData } from "../shared/types.ts";
import { Cabin } from "./cabin/cabin.ts";
import type { Picks } from "./cabin/console.ts";
import { Mouth } from "./cabin/mouth.ts";
import { Backend, type IndexerRun, type Research } from "./data/backend.ts";
import { GameAudio } from "./engine/audio.ts";
import { Gfx } from "./engine/gfx.ts";
import { Input } from "./engine/input.ts";
import { line } from "./world/line.ts";
import { clamp } from "./engine/math.ts";
import { FONTS } from "./engine/text.ts";
import { Voices } from "./engine/voices.ts";
import { Ride } from "./ride/ride.ts";
import { Save } from "./save.ts";
import type { Place, Services } from "./services.ts";
import { CAST } from "./story/cast.ts";
import { fill, formatAnswer, wrongLine } from "./story/lines.ts";
import { FIRST_CALL, FIRST_SLIP, LOOK, MORNING, NONCE_ZERO, STORY, WAKE, type Line } from "./story/script.ts";
import { Talk } from "./story/talk.ts";

/** Where the player goes from the cabin. */
type Destination = { chapter: Chapter; level: Promise<LevelData>; look: string };

const wait = (seconds: number) => new Promise<void>((done) => setTimeout(done, seconds * 1000));
const query = new URLSearchParams(location.search);

/** Who is where, and what happens next. */
class Game {
  private readonly services: Services;
  private place: Place | null = null;
  /** Plays by itself, for tests: `?autopilot`. */
  readonly autopilot = query.has("autopilot");
  private readonly tempo = Number(query.get("tempo") ?? 1);
  private readonly caption = document.querySelector<HTMLElement>("#caption")!;
  private last = 0;
  /** An answer that came in while the player was somewhere else. */
  private lateAnswer: Line[] = [];

  constructor(services: Services) {
    this.services = services;
    const { audio, talk, save } = services;
    const wake = () => void audio.context.resume();
    addEventListener("pointerdown", wake);
    addEventListener("keydown", wake);
    talk.onLine = (line) => {
      this.caption.textContent = save.data.captions ? `${CAST[line[0]].name}: ${line[1]}` : "";
    };
    document.addEventListener("visibilitychange", () => {
      if (document.hidden && this.place instanceof Ride && !this.autopilot) this.place.pause();
    });
  }

  // ---- The loop ----

  readonly frame = (now: number): void => {
    requestAnimationFrame(this.frame);
    const dt = clamp((now - this.last) / 1000, 0, 0.05) * this.tempo;
    this.last = now;
    this.step(dt);
    if (this.place) this.services.gfx.render(dt);
  };
  /** Moves the world on. Long steps are cut up, so a slow machine plays the same game. */
  step(dt: number): void {
    const { audio, input, gfx, talk } = this.services;
    for (let left = dt; left > 1e-6; ) {
      const slice = Math.min(left, 1 / 30);
      left -= slice;
      if (this.autopilot) this.play(slice);
      input.steer(slice);
      gfx.advance(slice);
      if (!(this.place instanceof Ride && this.place.braked)) talk.update(slice);
      this.place?.update(slice);
      input.endFrame();
    }
    if (!talk.busy && this.caption.textContent) this.caption.textContent = "";
    if (audio.context.state === "running") audio.update();
  }

  private async goTo<T extends Place>(load: () => Promise<T>): Promise<T> {
    const { gfx, talk } = this.services;
    talk.hush();
    this.place?.dispose();
    this.place = null;
    gfx.cut(0);
    const place = await load();
    this.place = place;
    gfx.setScene(place.scene, gfx.exposure);
    void gfx.fadeTo(1, 1.4);
    return place;
  }

  // ---- The story ----

  async start(): Promise<void> {
    if (!this.autopilot && !query.has("skip")) {
      const mouth = await this.goTo(() => Mouth.load(this.services));
      await mouth.enter();
    }
    for (;;) {
      const destination = await this.visitCabin();
      await this.ride(destination);
    }
  }
  private get next(): Chapter | undefined {
    return CHAPTERS.find(({ id }) => !this.services.save.data.completed.includes(id));
  }
  private get words(): string[] {
    return CHAPTERS.filter(({ id }) => this.services.save.data.completed.includes(id)).flatMap(({ seedWords }) => seedWords);
  }
  private isReady(chapter: Chapter): boolean {
    return !chapter.question || this.services.save.data.answered.includes(chapter.id);
  }
  private heard(scene: string): boolean {
    return this.services.save.data.heard.includes(scene);
  }
  private remember(scene: string): void {
    if (this.heard(scene)) return;
    this.services.save.data.heard.push(scene);
    this.services.save.write();
  }

  private async visitCabin(): Promise<Destination> {
    const { save, audio, talk, backend, voices, gfx } = this.services;
    const { data } = save;
    const { next } = this;
    const progress = data.completed.length;
    const dark = next?.id === "locks" && !this.heard("zero");
    const morning = !next && !data.finished;
    let leave!: (destination: Destination) => void;
    const destination = new Promise<Destination>((done) => (leave = done));
    const to = (chapter: Chapter, look: string = chapter.id) => leave({ chapter, level: backend.level(chapter.id), look });
    let typed: (() => void) | null = null;

    void voices.prepare("cabin", ...(next ? [next.id] : ["morning"]), ...(dark ? ["zero"] : []));
    const cabin = await this.goTo(() =>
      Cabin.load(this.services, { progress, words: this.words, slips: progress, mood: dark ? "dark" : morning || data.finished ? "morning" : "ordinary" }, {
        leave: () => {},
        ride: (chapter) => to(chapter),
        rideResearch: (found, run) => leave(this.research(found, run)),
        erase: () => {
          save.reset();
          location.reload();
        },
        typePhrase: () => typed?.(),
        answered: (chapter, run, isRight, picks) => void this.answered(cabin, chapter, run, isRight, picks),
      }),
    );
    audio.play(dark ? "uneasy" : progress >= 9 && next ? "uneasy" : "cabin");
    audio.gateMusic(dark ? 0 : 1, 2);

    /** What touching a thing does now, on top of what it always does. */
    const wanted = new Map<string, () => void>();
    const touched = (id: string) => new Promise<void>((done) => wanted.set(id, () => {
      wanted.delete(id);
      done();
    }));
    cabin.onTouch = (id) => {
      const waiting = wanted.get(id);
      if (waiting) return waiting();
      if (id === "door") {
        if (!cabin.unlocked) return audio.denied();
        if (next && this.isReady(next)) return void cabin.openDoor().then(() => to(next));
        if (morning) return void cabin.openDoor().then(() => to(CHAPTERS.find((chapter) => chapter.id === "head")!, "morning"));
        cabin.console.open("timetable");
        return cabin.sit();
      }
      if (id === "terminal") {
        if (cabin.console.page === "wall" || cabin.console.page === "phrase") return cabin.sit();
        if (next?.question && this.heard(`brief-${next.id}`) && !this.isReady(next)) cabin.console.chapter = next;
        if (cabin.console.page !== "running") cabin.console.open("menu");
        return cabin.sit();
      }
      const looks = LOOK[id === "lamp" || id === "plates" || id === "phone" ? "" : id];
      const line = looks?.filter(({ from }) => progress >= from).at(-1)?.line;
      if (line && !talk.busy) void talk.say([line]);
    };
    this.autoCabin = { cabin, next: next ?? null, wanted };

    if (dark) await this.nonceZero(cabin, touched, (resolver) => (typed = resolver));
    if (morning) {
      await this.morning(cabin, touched);
      cabin.unlocked = true;
      return this.leaving(destination);
    }
    if (!next) {
      cabin.unlocked = true;
      audio.play("bright");
      return this.leaving(destination);
    }

    const scene = `brief-${next.id}`;
    if (!this.heard(scene)) {
      await wait(1.2);
      if (progress > 0) {
        cabin.printer.print("0xINES", next.id === "head" ? "Thu. did it arrive?" : "Tue. did it arrive?");
        await wait(1.4);
      }
      await talk.say(next.id === "genesis" ? WAKE : [...(next.id === "dao" ? FIRST_SLIP : []), ...STORY[next.id].debrief]);
      const briefing = next.id === "genesis" ? FIRST_CALL : STORY[next.id].briefing;
      if (briefing.length > 0) {
        cabin.ringing = true;
        await touched("phone");
        cabin.ringing = false;
        audio.pickUp();
        await wait(0.5);
        await talk.say(briefing);
      }
      this.remember(scene);
    }
    cabin.console.chapter = this.isReady(next) ? null : next;
    if (this.isReady(next)) cabin.unlocked = true;
    void gfx;
    return this.leaving(destination);
  }
  private async leaving(destination: Promise<Destination>): Promise<Destination> {
    const chosen = await destination;
    this.autoCabin = null;
    this.services.input.onKey = null;
    await this.services.gfx.fadeTo(0, 0.6);
    return chosen;
  }

  private async answered(cabin: Cabin, chapter: Chapter, run: IndexerRun, isRight: boolean, picks: Picks): Promise<void> {
    const { save, talk, audio } = this.services;
    save.data.eventsIndexed += run.progress.events;
    save.write();
    if (run.progress.status === "failed") return audio.denied();
    const { measure } = run.spec;
    const answer = formatAnswer(run.progress.answer, measure.kind === "sum" ? measure.decimals : 0);
    const story = STORY[chapter.id];
    if (!isRight) {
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
    await talk.say(lines);
    cabin.console.chapter = null;
    cabin.unlocked = true;
    audio.clunk(0.7);
  }

  private research(found: Research, run: IndexerRun): Destination {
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

  private async ride({ chapter, level, look }: Destination): Promise<void> {
    const { save, gfx, talk } = this.services;
    let source: LevelData;
    try {
      source = await level;
    } catch (error) {
      console.error("That stretch of the chain didn't load, so the recorded one is used instead.", error);
      source = await (await fetch(`./data/level-${chapter.id}.json`)).json();
    }
    if (look === "morning") source = { ...source, blocks: source.blocks.slice(-20) };
    const ride = await this.goTo(() => Ride.load(this.services, chapter, source, look));
    if (this.lateAnswer.length) {
      void talk.say(this.lateAnswer);
      this.lateAnswer = [];
    }
    const result = await new Promise<Ride["result"] | null>((done) => {
      ride.onDone = done;
      ride.onQuit = () => done(null);
    });
    await gfx.fadeTo(0, 1.1);
    if (!result) return;
    const { data } = save;
    data.read += result.read;
    data.halls += result.halls;
    if (look === chapter.id && chapter.id !== "dyor" && !data.completed.includes(chapter.id)) data.completed.push(chapter.id);
    save.write();
  }

  /** The room with the stove out. */
  private async nonceZero(cabin: Cabin, touched: (id: string) => Promise<void>, onTyped: (resolve: () => void) => void): Promise<void> {
    const { talk, audio, gfx } = this.services;
    const words = this.words;
    await wait(1.5);
    await talk.say(NONCE_ZERO.before);
    await touched("window");
    audio.key();
    await talk.say(NONCE_ZERO.glass);
    cabin.ringing = true;
    await touched("phone");
    cabin.ringing = false;
    audio.pickUp();
    await wait(0.6);
    await talk.say(NONCE_ZERO.call);
    cabin.console.words = words;
    cabin.console.open("phrase");
    audio.denied();
    await talk.say(NONCE_ZERO.choose);
    const typed = new Promise<"typed">((done) => onTyped(() => done("typed")));
    const read = new Promise<"read">((done) => {
      cabin.onPlateRead = (count) => count >= words.length && done("read");
      void touched("lamp").then(() => {
        cabin.stand();
        cabin.takeTorch();
      });
    });
    if ((await Promise.race([typed, read])) === "typed") {
      cabin.console.open("wall");
      audio.powerDown();
      gfx.grey = 1;
      await talk.say(NONCE_ZERO.typed);
      await gfx.fadeTo(0, 2);
      await wait(1.5);
      cabin.stand();
      cabin.console.open("phrase");
      gfx.grey = 0.35;
      void gfx.fadeTo(1, 2);
      await talk.say(NONCE_ZERO.after);
      await read;
    }
    cabin.console.open("menu");
    await talk.say(NONCE_ZERO.read);
    await talk.say(NONCE_ZERO.refused);
    this.remember("zero");
    void cabin;
  }

  private async morning(cabin: Cabin, touched: (id: string) => Promise<void>): Promise<void> {
    const { talk, audio } = this.services;
    audio.play("together");
    audio.gateMusic(0.6, 3);
    await wait(1.5);
    await talk.say(MORNING.room);
    cabin.printer.print("VOTES", "FOR 9,207  AGAINST 1");
    await wait(2.2);
    await talk.say(MORNING.vote);
    await touched("tin");
    cabin.liftRadio();
    audio.scrape();
    await wait(1.2);
    await talk.say(MORNING.tin);
    await talk.say(MORNING.send);
    await touched("send");
    cabin.pressSend();
    cabin.printer.print("TO 0xINES", "it arrived");
    await wait(2.4);
    await talk.say(MORNING.sent);
  }

  // ---- For tests ----

  private autoCabin: { cabin: Cabin; next: Chapter | null; wanted: Map<string, () => void> } | null = null;
  private autoIn = 0;
  private deploying = false;
  private play(dt: number): void {
    const { talk, input, backend, save } = this.services;
    talk.skip();
    if (this.place instanceof Ride) {
      const { place } = this;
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
    if (wanted.has("lamp")) return wanted.get("lamp")!();
    if (cabin.torchHeld) return cabin.readAllPlates();
    const waiting = [...wanted.values()][0];
    if (waiting) return waiting();
    if (cabin.unlocked) {
      if (save.data.finished) document.body.dataset["finished"] = "true";
      else cabin.onTouch?.("door");
    } else if (next?.question && cabin.console.chapter && !this.deploying) {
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

export async function boot(): Promise<void> {
  const canvas = document.querySelector<HTMLCanvasElement>("#game")!;
  // Lettering is drawn into textures, so the typefaces have to be here first. If they can't be, others do.
  await Promise.race([Promise.all([`600 40px ${FONTS.sign}`, `500 40px ${FONTS.sign}`, `700 40px ${FONTS.typed}`, `400 40px ${FONTS.typed}`, `500 40px ${FONTS.screen}`, `600 40px ${FONTS.screen}`].map((font) => document.fonts.load(font))), wait(3)]).catch(() => {});
  let gfx: Gfx;
  try {
    gfx = new Gfx(canvas);
  } catch (error) {
    console.error(error);
    document.querySelector("#caption")!.textContent = "This browser can't draw in 3D. Turn on hardware acceleration in its settings, or open the game in another browser.";
    return;
  }
  const save = new Save();
  const audio = new GameAudio(new AudioContext({ latencyHint: "interactive" }));
  audio.setVolume(save.data.music, save.data.effects, save.data.voices);
  const voices = new Voices(audio);
  const environment = new THREE.PMREMGenerator(gfx.renderer).fromScene(new RoomEnvironment(), 0.04).texture;
  const quality = query.get("quality") ?? save.data.quality;
  if (quality === "low" || quality === "medium" || quality === "high") gfx.setQuality(quality, true);
  const game = new Game({ gfx, input: new Input(canvas), audio, voices, talk: new Talk(voices), backend: await Backend.connect(), save, environment });
  Object.assign(window, { game });
  requestAnimationFrame(game.frame);
  await game.start();
}
