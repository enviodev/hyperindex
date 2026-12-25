import type { Cabin } from "../cabin/cabin.ts";
import type { DarkRoom } from "../cabin/dark-room.ts";
import type { Services } from "../services.ts";
import { NEVER_LEFT, whatQuorumKnows } from "./quorum-has-read-you.ts";
import { type Line, NONCE_ZERO } from "./script.ts";

/** The list has been torn up. Nothing is written down about anybody after that. */
export const PAPER_TORN = "paper-torn";
/** Seconds that somebody may look around before they are told again, each time. After that they have left the room, or know. */
const NUDGES_AFTER = [9, 22, 40];
const seconds = (many: number) => new Promise<void>((done) => setTimeout(done, many * 1000));

type Touch = Parameters<Cabin["suggest"]>[0];
interface Dark {
  services: Services;
  cabin: Cabin;
  room: DarkRoom;
  words: string[];
  /** Somebody typed the words, has seen what comes of it, and is put back before they did. */
  isAtTheWall: boolean;
  /** Resolves once a thing has been done. Its edge breathes until then, or that of `breathing`. */
  touched(id: Exclude<Touch, null | "biscuits" | "rubber" | "wire-plug">, breathing?: Touch): Promise<void>;
  /** Told how to be told that the words are being typed. */
  onTyped(resolve: () => void): void;
  /** Nobody has left for somewhere else in the meantime. */
  isHere(): boolean;
  heard(scene: string): boolean;
  remember(scene: string): void;
}

/** The room with the blanket over its window. Nobody says more than three lines before there is something to do. */
export async function darkStory({ services, cabin, room, words, isAtTheWall, touched, onTyped, isHere, heard, remember }: Dark): Promise<"typed" | "read"> {
  const { talk, audio, gfx, save } = services;
  const { nudges } = NONCE_ZERO;
  /** Waits for one thing, and says so again to somebody who doesn't find it. */
  const act = async (id: Parameters<Dark["touched"]>[0], nudge?: Line, breathing?: Touch): Promise<void> => {
    let isDone = false;
    const done = touched(id, breathing).then(() => (isDone = true));
    if (nudge)
      void (async () => {
        for (const after of NUDGES_AFTER) {
          await seconds(after);
          if (isDone || !isHere()) return;
          if (!talk.busy) void talk.say([nudge]);
        }
      })();
    await done;
  };
  const takeLamp = async () => {
    await act("lamp", nudges.lamp);
    cabin.takeTorch();
  };
  const answer = () => {
    cabin.isAnswered = true;
    audio.pickUp();
    room.breathes(1);
  };
  const hangUp = async () => {
    await act("phone");
    cabin.isAnswered = false;
    audio.clunk(0.6);
    room.breathes(0);
  };

  if (heard(PAPER_TORN)) room.isStoveLit = true;
  await seconds(1.2);
  room.isBulbOut = true;
  if (isAtTheWall) {
    cabin.flipPlate();
    cabin.isAnswered = true;
    room.breathes(1);
  } else {
    audio.powerDown();
    await seconds(1.6);
    await talk.say(NONCE_ZERO.lights);
    await takeLamp();
    await talk.say(NONCE_ZERO.wire);
    await act("wire", nudges.wire, "wire-plug");
    audio.clunk(1);
    await seconds(1.4);
    cabin.ringing = true;
    await talk.say(NONCE_ZERO.unplugged);
    await act("phone");
    cabin.ringing = false;
    answer();
    await seconds(1.8);
    await talk.say(NONCE_ZERO.eight);
    await hangUp();
    await seconds(2.2);
    answer();
    await seconds(0.8);
    await talk.say(NONCE_ZERO.liftsItself);
    room.awaitsHand = true;
    await act("mitten", nudges.hold, "phone");
    await talk.say(NONCE_ZERO.covered);
    room.uncover();
    await seconds(0.6);
    if (!heard(PAPER_TORN)) await readOut();
    await talk.say(NONCE_ZERO.greg);
    await act("peg", nudges.peg);
    cabin.flipPlate();
    await seconds(1);
    await talk.say(NONCE_ZERO.peg);
  }

  cabin.console.words = words;
  // Somebody in a hurry types them while they are still being told.
  const typed = new Promise<"typed">((done) =>
    onTyped(() => {
      talk.hush();
      done("typed");
    }),
  );
  cabin.console.open("phrase");
  // The words are over the desk.
  cabin.lookTowards(0);
  if (!isAtTheWall) audio.denied();
  await talk.say(isAtTheWall ? NONCE_ZERO.after : NONCE_ZERO.choose);
  const read = (async (): Promise<"read"> => {
    if (!cabin.torchHeld) {
      await takeLamp();
      cabin.stand();
    }
    const isLit = act("plates", nudges.wall);
    cabin.onPlateRead = (count) => count >= words.length && cabin.onTouch?.("plates");
    await isLit;
    return "read";
  })();
  if ((await Promise.race([typed, read])) === "typed") {
    cabin.console.open("wall");
    audio.powerDown();
    gfx.grey = 1;
    await talk.say(NONCE_ZERO.typed);
    return "typed";
  }
  cabin.console.open("menu");
  await talk.say(NONCE_ZERO.read);
  await talk.say(NONCE_ZERO.refused);
  await act("blanket", nudges.blanket);
  audio.scrape();
  cabin.letSunIn();
  audio.play("cabin");
  audio.gateMusic(1, 3);
  await seconds(2);
  await talk.say(NONCE_ZERO.sun);
  await hangUp();
  remember("zero");
  return "read";

  /** What he knows is on the paper: he says the same to everybody, and it is only true together with that. */
  async function readOut(): Promise<void> {
    await talk.say(NONCE_ZERO.heardThat);
    room.isReading = true;
    const [first, ...others] = whatQuorumKnows(save.data);
    print(first!.paper);
    // Whoever is quick has read it before he has said what it is.
    await Promise.all([talk.say([first!.said]), act("paper", nudges.paper)]);
    for (const { said, paper } of others) {
      await pullUp(paper);
      await talk.say([said]);
    }
    await pullUp(NEVER_LEFT);
    await talk.say(NONCE_ZERO.lesson);
    room.list.offerHandle();
    await act("tear", nudges.tear);
    audio.scrape();
    room.tear();
    save.data.noticed = null;
    remember(PAPER_TORN);
    await seconds(1);
    await talk.say(NONCE_ZERO.torn);
    await act("stove");
    await room.burn();
    audio.thump();
    await seconds(1.4);
    await talk.say(NONCE_ZERO.burnt);
  }
  /** It has stuck, and whoever wants to know the rest has to want it. */
  async function pullUp(paper: string[]): Promise<void> {
    room.offerMore(paper);
    await act("next", nudges.next);
    room.list.comeUp();
    show(paper);
  }
  function print(paper: string[]): void {
    room.list.add(paper);
    show(paper);
  }
  function show(paper: string[]): void {
    document.querySelector("#spoken")!.append(Object.assign(document.createElement("p"), { textContent: `ON THE PAPER: ${paper.join(" ")}` }));
  }
}
