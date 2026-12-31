// Off is off. What makes a sound passes the volume that it belongs to, what the story silences is silent, and nothing piles up in the meantime.
import { readFileSync } from "node:fs";
import { afterEach, expect, test, vi } from "vitest";
import { GameAudio, type SongId } from "../src/engine/audio.ts";
import { openSound } from "../src/engine/open-sound.ts";
import { goOnPaper, hear, listOfPaths, loudnessOf, onPaper, type Paper, type PaperNode, peakOf, RATE, whyNothingIsHeard } from "./heard.ts";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const SONGS = ["bright", "silly", "grand", "grief", "engine", "uneasy", "together"] as const satisfies SongId[];
const HASH = "0x9b1a7c30e5f2d4c8b6a19e3f7d5c2b4a68091f3e";
const recording = (audio: GameAudio, seconds: number): AudioBuffer => {
  const { context } = audio;
  const buffer = context.createBuffer(1, seconds * context.sampleRate, context.sampleRate);
  buffer.copyToChannel(Float32Array.from({ length: buffer.length }, (_, i) => Math.sin(i / 9) * 0.5), 0);
  return buffer;
};
/** Neither a sound nor a volume. */
const NOT_HEARD = ["constructor", "update", "wake", "stop", "setVolume", "gateMusic", "hushMusic", "setRoom", "prepareRooms", "setQuiet", "setHash", "voiceLoudness", "note", "from", "listensFrom", "sits", "wheelIs"];
const source = readFileSync(new URL("../src/engine/audio.ts", import.meta.url), "utf8");
const isPrivate = (name: string) => new RegExp(`^  private (async )?${name}\\(`, "m").test(source);
/** All that others can call, so a new one is in here by itself. Those that can't do with a 1 for everything say what they need. */
const calls: [name: string, call: (audio: GameAudio) => void][] = Object.entries(Object.getOwnPropertyDescriptors(GameAudio.prototype))
  .filter(([name, { value }]) => typeof value === "function" && !NOT_HEARD.includes(name) && !isPrivate(name))
  .flatMap(([name, { value }]): [string, (audio: GameAudio) => void][] => {
    if (name === "play") return SONGS.map((song) => [`play ${song}`, (audio) => audio.play(song)]);
    if (name === "speak") return (["radio", "telephone", "intercom"] as const).map((device) => [`speak ${device}`, (audio) => audio.speak(recording(audio, 1), 0, 1, device, 0.5)]);
    if (name === "toot") return [0, 0.6, 1].map((far) => [`toot ${far}`, (audio) => audio.toot(1, far)]);
    if (name === "impact") return [["impact", (audio) => audio.impact(0.2, 3)]];
    if (name === "rattle") return [["rattle", (audio) => audio.rattle(6, 0.4)]];
    if (name === "giantStep") return [0.3, 1].map((near) => [`giantStep ${near}`, (audio) => audio.giantStep(near)]);
    return [[name, (audio) => (value as (...given: number[]) => unknown).apply(audio, Array(value.length).fill(1))]];
  });

const GROUPS = ["music", "effects", "voices"] as const;
/** The nodes that change with each volume, found by turning it. */
function fadersOf(audio: GameAudio, paper: Paper, nodes: Set<PaperNode>): Record<(typeof GROUPS)[number], Set<PaperNode>> {
  const levels = () => new Map([...nodes].filter(({ kind }) => kind === "Gain").map((node) => [node, node.setting("gain").value]));
  const turned = (group: number) => {
    const volumes = (of: number) => [0, 1, 2].map((i) => (i === group ? of : 1)) as [number, number, number];
    audio.setVolume(...volumes(1));
    goOnPaper(paper, audio, 2, () => {});
    const before = levels();
    audio.setVolume(...volumes(0));
    goOnPaper(paper, audio, 2, () => {});
    return new Set([...levels()].filter(([node, level]) => level < 1e-6 && before.get(node)! > 0.1).map(([node]) => node));
  };
  return { music: turned(0), effects: turned(1), voices: turned(2) };
}

test("whatever makes a sound passes one volume on every way to the speakers, and it is the one of its group", async () => {
  const paper = onPaper();
  const audio = new GameAudio(paper.context);
  await audio.whenToysSound;
  const made = new Map<string, PaperNode[]>([["always there", [...paper.sources]]]);
  audio.setHash(HASH);
  // Or its way out wouldn't be among those that are followed.
  audio.musicBox(1);
  for (const [name, call] of calls) {
    const before = paper.sources.length;
    call(audio);
    goOnPaper(paper, audio, 3, () => {});
    made.set(name, paper.sources.slice(before));
    audio.stop();
    audio.cryo(0);
    audio.setWheels(0);
  }
  // The tune of the room is worked out first.
  const beforeTheme = paper.sources.length;
  audio.play("cabin");
  await vi.waitFor(() => expect(paper.sources.length).toBe(beforeTheme + 1), 10_000);
  made.set("play cabin", paper.sources.slice(beforeTheme));
  const paths = [...made].map(([name, sources]) => [name, sources.flatMap((source) => listOfPaths(source, 0))] as const);
  const faders = fadersOf(audio, paper, new Set(paths.flatMap(([, ways]) => ways.flatMap(({ nodes }) => nodes))));
  const groupsOf = Object.fromEntries(
    paths.filter(([, ways]) => ways.length > 0).map(([name, ways]) => [name, [...new Set(ways.map(({ nodes }) => GROUPS.filter((group) => nodes.some((node) => faders[group].has(node))).join(" and ") || "none"))].join(" or ")]),
  );
  const others = Object.fromEntries(Object.entries(groupsOf).filter(([, groups]) => groups !== "effects"));
  expect({ others, areThereMany: Object.keys(groupsOf).length > 45 }).toEqual({
    others: { ...Object.fromEntries(SONGS.map((song) => [`play ${song}`, "music"])), "play cabin": "music", "speak radio": "voices", "speak telephone": "voices", "speak intercom": "voices" },
    areThereMany: true,
  });
});

test.skipIf(whyNothingIsHeard)("with everything turned down there is nothing to hear, whatever happens", async () => {
  const heard = await hear(GameAudio, calls.length * 0.25 + 1, (audio, at) => {
    audio.setVolume(0, 0, 0);
    audio.setHash(HASH);
    audio.setRoom("nursery");
    audio.musicBox(1);
    for (const [i, [, call]] of calls.entries()) at(i * 0.25, () => call(audio));
  });
  // One step of 16 bits.
  expect(peakOf(heard)).toBeLessThan(-90);
}, 120_000);

test.skipIf(whyNothingIsHeard)("each way to turn the music down takes off as much as it says, and a gate that is shut is silent", async () => {
  const each = 2;
  const end = SONGS.length * each;
  // The tune makes way for whoever speaks, so only the ground under it is compared.
  const play = (turnDown: (audio: GameAudio) => void) =>
    hear(GameAudio, end + 7, (audio, at) => {
      audio.setVolume(0.7, 0.8, 0.9);
      audio.setRoom("nursery");
      audio.setHash(HASH);
      turnDown(audio);
      for (const [i, song] of SONGS.entries()) at(i * each, () => audio.play(song));
      at(end, () => audio.gateMusic(0, 0.5));
    }, { without: ["sine"] });
  const plain = await play(() => {});
  const ways = {
    gate: [0.4, await play((audio) => audio.gateMusic(0.4, 0.01))],
    hush: [0.25, await play((audio) => audio.hushMusic(0.25, 0.01))],
    duck: [0.29, await play((audio) => void audio.speak(audio.context.createBuffer(1, (end + 1) * RATE, RATE), 0, end, "intercom", 0))],
  } as const;
  const faults = Object.entries(ways).flatMap(([name, [level, heard]]) => {
    const missing = loudnessOf(heard, 1, end).whole - loudnessOf(plain, 1, end).whole - 20 * Math.log10(level);
    return Math.abs(missing) < 0.5 ? [] : [`${name}: ${missing.toFixed(1)} dB off`];
  });
  expect({ faults, isSilent: loudnessOf(plain, end + 4).most < -70 }).toEqual({ faults: [], isSilent: true });
}, 120_000);

test.skipIf(whyNothingIsHeard)("how loud the robot is can be asked at any moment, whatever his volume is, and nobody else counts", async () => {
  const loudness = async (device: "radio" | "telephone" | "intercom", volume: number) => {
    let audio!: GameAudio;
    // What it hears at the very end is still there afterwards.
    await hear(GameAudio, 1, (own) => {
      audio = own;
      audio.setVolume(0, 0, volume);
      audio.speak(recording(audio, 2), 0, 2, device, 0);
    });
    return audio.voiceLoudness();
  };
  const [his, hisInAWhisper, caller, helpline] = [await loudness("radio", 1), await loudness("radio", 0.01), await loudness("telephone", 1), await loudness("intercom", 1)];
  expect({ isLoud: his > 0.5 && his <= 1, isTheSame: his === hisInAWhisper, others: [caller, helpline] }).toEqual({ isLoud: true, isTheSame: true, others: [0, 0] });
}, 60_000);

/** A page with a machine for sound on paper. */
function openPage() {
  const paper = onPaper();
  const page = { hidden: false, onChange: () => {}, addEventListener: (_: string, listen: () => void) => (page.onChange = listen) };
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.stubGlobal("document", page);
  vi.stubGlobal("AudioContext", class {
    constructor() {
      return paper.context;
    }
  });
  const hide = (isHidden: boolean) => {
    page.hidden = isHidden;
    page.onChange();
  };
  return { paper, hide, audio: new GameAudio(openSound(), { isLoading: true }) };
}

test("whoever turns everything down has a machine that stands still, until something is turned up again", () => {
  const { paper, hide, audio } = openPage();
  const states: Record<string, AudioContextState> = {};
  const note = (when: string) => (states[when] = audio.context.state);
  audio.setVolume(0.7, 0.8, 0.9);
  note("at first");
  audio.setVolume(0, 0, 0);
  vi.advanceTimersByTime(200);
  note("while it fades");
  hide(true);
  vi.advanceTimersByTime(200);
  hide(false);
  note("back on the page");
  audio.wake();
  note("after a press");
  const before = paper.sources.length;
  audio.play("grand");
  audio.stomp();
  audio.bell();
  audio.update();
  const begun = paper.sources.length - before;
  audio.setVolume(0, 0.5, 0);
  note("turned up");
  hide(true);
  note("page hidden");
  hide(false);
  note("page back");
  expect({ states, begun }).toEqual({
    states: { "at first": "running", "while it fades": "running", "back on the page": "suspended", "after a press": "suspended", "turned up": "running", "page hidden": "suspended", "page back": "running" },
    begun: 0,
  });
});

test("whoever is cut off by turning everything down doesn't finish the sentence when something is turned up again", () => {
  const { paper, audio } = openPage();
  audio.setVolume(0.7, 0.8, 0.9);
  const before = paper.sources.length;
  audio.speak(recording(audio, 5), 0, 5, "radio", 0);
  const said = paper.sources.slice(before);
  audio.setVolume(0, 0, 0);
  vi.advanceTimersByTime(400);
  audio.setVolume(0.7, 0.8, 0.9);
  expect(said.map(({ stopsAt }) => stopsAt <= paper.clock.now + 0.05)).toEqual([true, true]);
});
