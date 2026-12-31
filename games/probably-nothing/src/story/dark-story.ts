import type { Cabin } from "../cabin/cabin.ts";
import type { DarkRoom } from "../cabin/dark-room.ts";
import { SHADOW_SEEN } from "../cabin/paper-duck.ts";
import type { Services } from "../services.ts";
import { NEVER_LEFT, whatHelplineKnows } from "./helpline-has-read-you.ts";
import { type Nudges, DARK_ROOM } from "./script.ts";

/** The list has been torn up. Nothing is written down about anybody after that. */
export const PAPER_TORN = "paper-torn";
const seconds = (many: number) => new Promise<void>((done) => setTimeout(done, many * 1000));

type Touch = Parameters<Cabin["suggest"]>[0];
interface Dark {
  services: Services;
  cabin: Cabin;
  room: DarkRoom;
  /** Somebody typed the words, has seen what comes of it, and is put back before they did. */
  hasToldTheWords: boolean;
  /** Resolves once a thing has been done. Its edge breathes until then, or that of `breathing`, and somebody who doesn't find it is told so in `words`. */
  act(id: Exclude<Touch, null | "biscuits" | "rubber" | "wire-plug">, words: Nudges, breathing?: Touch): Promise<void>;
  /** Told how to be told that the words are being typed. */
  onTyped(resolve: () => void): void;
  heard(scene: string): boolean;
  remember(scene: string): void;
}

/**
 * The room with the blanket over its window, one step at a time: take the lamp, pull the plug, pick up all the same, read
 * the list about yourself and burn it, say no to whoever wants the words, and let the sun in.
 */
export async function darkStory({ services, cabin, room, hasToldTheWords, act, onTyped, heard, remember }: Dark): Promise<"typed" | "refused"> {
  const { talk, audio, gfx, save } = services;
  const { nudges } = DARK_ROOM;
  const answer = () => {
    cabin.isAnswered = true;
    audio.pickUp();
    room.breathes(1);
  };

  if (heard(PAPER_TORN)) room.isStoveLit = true;
  await seconds(1.2);
  room.isBulbOut = true;
  if (hasToldTheWords) {
    cabin.isAnswered = true;
    room.breathes(1);
  } else {
    audio.powerDown();
    await seconds(1);
    await talk.say(DARK_ROOM.lights);
    await act("lamp", nudges.lamp);
    cabin.takeTorch();
    cabin.ringing = true;
    if (!heard(SHADOW_SEEN)) {
      remember(SHADOW_SEEN);
      cabin.castShadow();
    }
    await talk.say(DARK_ROOM.wire);
    await act("wire", nudges.wire, "wire-plug");
    cabin.ringing = false;
    audio.clunk(1);
    await seconds(1.4);
    cabin.ringing = true;
    await talk.say(DARK_ROOM.unplugged);
    await act("phone", nudges.pickUp);
    cabin.ringing = false;
    answer();
    await seconds(0.8);
    if (!heard(PAPER_TORN)) await readOut();
  }

  cabin.console.open("phrase");
  // The window that asks is over the desk.
  cabin.lookTowards(0);
  if (!hasToldTheWords) audio.denied();
  // Somebody in a hurry types them while they are still being told.
  const typed = new Promise<"typed">((done) =>
    onTyped(() => {
      talk.hush();
      done("typed");
    }),
  );
  void talk.say(hasToldTheWords ? DARK_ROOM.after : DARK_ROOM.choose);
  const refused = act("phone", nudges.hangUp).then(() => "refused" as const);
  if ((await Promise.race([typed, refused])) === "typed") {
    cabin.console.open("wall");
    audio.powerDown();
    gfx.grey = 1;
    await talk.say(DARK_ROOM.typed);
    return "typed";
  }
  talk.hush();
  cabin.isAnswered = false;
  audio.clunk(0.6);
  room.breathes(0);
  cabin.console.open("menu");
  const [toldWhy, ...onwards] = DARK_ROOM.refused;
  await talk.say([toldWhy!]);
  cabin.gm9LooksAt("pig");
  await seconds(1);
  cabin.gm9LooksAt(null);
  await talk.say(onwards);
  await act("blanket", nudges.blanket);
  audio.scrape();
  cabin.letSunIn();
  audio.play("cabin");
  audio.gateMusic(1, 3);
  await seconds(2);
  remember("zero");
  return "refused";

  /** What it knows is on the paper: it says the same to everybody, and it is only true together with that. */
  async function readOut(): Promise<void> {
    await talk.say(DARK_ROOM.caller);
    room.isReading = true;
    const [first, ...others] = whatHelplineKnows(save.data);
    print(first!.paper);
    // Whoever is quick has read it before it has said what it is.
    await Promise.all([talk.say([first!.said]), act("paper", nudges.paper)]);
    for (const { said, paper } of others) {
      await pullUp(paper);
      await talk.say([said]);
    }
    await pullUp(NEVER_LEFT);
    await talk.say(DARK_ROOM.lesson);
    room.list.offerHandle();
    await act("tear", nudges.tear);
    audio.scrape();
    room.tear();
    save.data.noticed = null;
    remember(PAPER_TORN);
    await seconds(1);
    await talk.say(DARK_ROOM.torn);
    await act("stove", nudges.stove);
    await room.burn();
    audio.thump();
    await seconds(1.4);
    await talk.say(DARK_ROOM.burnt);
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
