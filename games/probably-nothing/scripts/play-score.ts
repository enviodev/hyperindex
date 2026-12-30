// Writes a minute of the music of three rides to files, with GM-9 in it: node scripts/play-score.ts <directory>
// With `--today` after it, the same minute with the song that the ride has now.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as webAudio from "node-web-audio-api";
import { GameAudio, type SongId } from "../src/engine/audio.ts";
import { BAND_SOUNDS } from "../src/engine/band-sounds.ts";
import { type Score, SCORES } from "../src/engine/score.ts";
import { musicLevel } from "../src/engine/theme.ts";
import { USUAL } from "../src/settings.ts";
import { CAST } from "../src/story/cast.ts";
import { voiceKey } from "../src/story/lines.ts";
import { STORY } from "../src/story/script.ts";
import { type Drive, heardOn } from "./band-on-a-ride.ts";

type RideId = keyof typeof SCORES;
/** Eight halls go by in a minute, so that everything that a ride does with its tune is in it. */
const MINUTES: Record<RideId, { song: SongId; halls: number[]; said: { from: number; hall: number; bandStops?: boolean }[] }> = {
  genesis: { song: "bright", halls: [0, 9, 18, 28, 33, 38, 46, 53], said: [{ from: 1, hall: 0 }, { from: 10, hall: 1, bandStops: true }, { from: 19, hall: 2 }] },
  kitties: { song: "silly", halls: [0, 3, 12, 19, 25, 31, 36, 40], said: [{ from: 4, hall: 1, bandStops: true }, { from: 15, hall: 2 }, { from: 41, hall: 7 }] },
  peg: { song: "grief", halls: [0, 9, 16, 21, 26, 31, 37, 45], said: [{ from: 28.5, hall: 6 }] },
};
const SECONDS = 60;
const RATE = 44100;
const FADES_FOR = 2.5;

const [directory, isToday] = [process.argv[2], process.argv.includes("--today")];
if (!directory) throw new Error("Say where the files should go: node scripts/play-score.ts <directory>");
const cues: Record<string, Record<string, [number, number]>> = JSON.parse(readFileSync("public/audio/voices.json", "utf8"));
Object.assign(globalThis, Object.fromEntries(["BiquadFilterNode", "GainNode", "StereoPannerNode", "AudioBufferSourceNode"].map((name) => [name, webAudio[name as keyof typeof webAudio]])));

/** Puts a whole ride's notes into the sound card at once, as the game would one by one. */
function play(context: OfflineAudioContext, score: Score, drive: Drive): void {
  const gain = (value: number, to: AudioNode) => {
    const node = context.createGain();
    node.gain.value = value;
    node.connect(to);
    return node;
  };
  const all = gain(musicLevel(USUAL.music), context.destination);
  const hall = context.createConvolver();
  hall.buffer = echo(context);
  hall.connect(all);
  const { notes, silences } = heardOn(drive, score);
  const buffers = new Map<string, AudioBuffer>();
  for (const note of notes) {
    const key = `${note.plays} ${note.midi} ${note.seconds}`;
    let buffer = buffers.get(key);
    if (!buffer) {
      const samples = BAND_SOUNDS[note.plays](RATE, 440 * 2 ** ((note.midi - 69) / 12), note.seconds);
      buffer = context.createBuffer(1, samples.length, RATE);
      buffer.copyToChannel(samples, 0);
      buffers.set(key, buffer);
    }
    const source = context.createBufferSource();
    source.buffer = buffer;
    const level = context.createGain();
    level.gain.value = note.volume;
    const place = context.createStereoPanner();
    place.pan.value = note.side;
    source.connect(level).connect(place).connect(all);
    place.connect(gain(ECHOES[note.plays], hall));
    source.start(note.starts);
    const silence = silences.find(({ parts, from }) => from > note.starts && (parts === "all" || note.part === "tune"));
    if (silence && silence.from < note.starts + buffer.duration) {
      level.gain.setValueAtTime(note.volume, silence.from);
      level.gain.linearRampToValueAtTime(0, silence.from + 0.12);
    }
  }
}
/** How much of each goes into the hall. */
const ECHOES = { pad: 0.25, bowed: 0.5, bass: 0.05, felt: 0.4, plucked: 0.22, woodenBar: 0.22, tine: 0.45 } as const;
/** A wooden hall, and not a mine: two seconds, and the high tones go first. */
function echo(context: OfflineAudioContext): AudioBuffer {
  const buffer = context.createBuffer(2, RATE * 2, RATE);
  for (const channel of [0, 1]) {
    const samples = buffer.getChannelData(channel);
    let [low, noise] = [0, 7 + channel];
    for (let i = 0; i < samples.length; i++) {
      noise = (Math.imul(noise, 1103515245) + 12345) >>> 0;
      const t = i / samples.length;
      low += (((noise >>> 8) / 2 ** 23 - 1) - low) * (0.5 - 0.42 * t);
      samples[i] = low * (1 - t) ** 3 * Math.min(1, i / (0.012 * RATE));
    }
  }
  return buffer;
}

function wav(channels: readonly Float32Array[]): Buffer {
  const { length } = channels[0]!;
  const file = Buffer.alloc(44 + length * 4);
  file.write("RIFF", 0);
  file.writeUInt32LE(36 + length * 4, 4);
  file.write("WAVEfmt ", 8);
  file.writeUInt32LE(16, 16);
  file.writeUInt16LE(1, 20);
  file.writeUInt16LE(2, 22);
  file.writeUInt32LE(RATE, 24);
  file.writeUInt32LE(RATE * 4, 28);
  file.writeUInt16LE(4, 32);
  file.writeUInt16LE(16, 34);
  file.write("data", 36);
  file.writeUInt32LE(length * 4, 40);
  for (let i = 0; i < length; i++) {
    const level = Math.min(1, (length - i) / (FADES_FOR * RATE));
    for (const [side, samples] of channels.entries()) file.writeInt16LE(Math.round(Math.max(-1, Math.min(1, samples[i]! * level)) * 32767), 44 + i * 4 + side * 2);
  }
  return file;
}

for (const id of Object.keys(MINUTES) as RideId[]) {
  const { song, halls, said } = MINUTES[id];
  const level: { blocks: { hash: string }[] } = JSON.parse(readFileSync(`public/data/level-${id}.json`, "utf8"));
  const lines = said.map(({ from, hall, bandStops = false }) => {
    const line = STORY[id].ride.find((entry) => entry.hall === hall)!.lines[0]!;
    const cue = cues[id]![voiceKey(...line)]!;
    return { from, to: from + cue[1], bandStops, line, cue };
  });
  const drive: Drive = { halls: halls.map((starts, i) => ({ starts, seed: level.blocks[i]!.hash })), scenes: STORY[id].ride.filter(({ about }) => about === "scene").map(({ hall }) => hall), lines, stands: [], seconds: SECONDS };

  const context = new webAudio.OfflineAudioContext(2, SECONDS * RATE, RATE) as unknown as OfflineAudioContext;
  let now = 0;
  Object.defineProperties(context, { currentTime: { get: () => now }, state: { get: () => "running" } });
  const audio = new GameAudio(context as unknown as AudioContext);
  audio.setVolume(isToday ? USUAL.music : 0, 0, USUAL.voices);
  const reel = await context.decodeAudioData(readFileSync(`public/audio/${id}.mp3`).buffer as ArrayBuffer);
  if (isToday) {
    audio.play(song);
    // While a file is written nothing is told that a voice has ended, so what turns the music down and up again is written here.
    const { gain } = Reflect.get(audio, "duck") as GainNode;
    Reflect.set(audio, "glide", (param: AudioParam, value: number) => param !== gain && param.setValueAtTime(value, now));
    for (const { from, to } of lines) for (const [level, at, goal] of [[1, from, 0.42], [0.42, to, 1]] as const) gain.setValueAtTime(level, at).linearRampToValueAtTime(goal, at + (goal < 1 ? 0.25 : 1.2));
  } else play(context, SCORES[id], drive);
  for (let picture = 0; picture < SECONDS * 30; picture++) {
    const before = now;
    now = picture / 30;
    // The voice begins a moment after it is asked for.
    for (const { from, line, cue } of lines) if (from - 0.04 > before && from - 0.04 <= now) audio.speak(reel, ...cue, CAST[line[0]].device, 0.3);
    const hall = halls.findIndex((starts) => starts > before && starts <= now);
    if (isToday && (hall >= 0 || picture === 0)) audio.setHash(level.blocks[Math.max(0, hall)]!.hash);
    audio.update();
  }
  now = 0;
  const heard = await context.startRendering();
  const path = join(directory, `${isToday ? "today" : "new"}-${id}.wav`);
  writeFileSync(path, wav([heard.getChannelData(0), heard.getChannelData(1)]));
  console.log(path);
}
