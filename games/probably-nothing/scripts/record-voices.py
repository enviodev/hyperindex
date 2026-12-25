"""Speaks the script with Kokoro, a text to speech model that runs on this machine.

    pip install kokoro-onnx soundfile
    curl -LO https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/kokoro-v1.0.onnx
    curl -LO https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/voices-v1.0.bin
    pnpm record:voices kokoro-v1.0.onnx voices-v1.0.bin

Lines already spoken are kept in node_modules/.voices, so changing one word is quick. Needs ffmpeg.
"""
import json, pathlib, re, subprocess, sys
import numpy as np, soundfile as sf
from kokoro_onnx import Kokoro

ROOT = pathlib.Path(__file__).parent.parent
CACHE = ROOT / "node_modules/.voices"
OUT = ROOT / "public/audio"
GAP = 0.35  # seconds of silence between lines, so an MP3's fuzzy edges never clip a word

# voice, speed, language, pitch
CAST = {
    "gm9": ("bm_fable", 0.98, "en-gb", 1.0),
    "quorum": ("bm_george", 0.96, "en-gb", 1.0),
    "nonce": ("am_onyx", 0.93, "en-us", 0.97),
    "max": ("bm_daniel", 0.95, "en-gb", 1.03),
    "serpent": ("am_puck", 1.05, "en-us", 1.0),
    "limiter": ("am_onyx", 0.8, "en-us", 0.8),
    "gentleman": ("bm_lewis", 0.9, "en-gb", 1.0),
    "ines": ("ef_dora", 0.92, "en-us", 1.0),
    "robot": ("am_puck", 0.92, "en-us", 1.18),
    "child": ("af_nicole", 1.0, "en-us", 1.22),
}
SAY = [
    (r"\bGM-(\d+)", r"Gee Em \1"), (r"\bgm\b", "gee em"), (r"\bser\b", "sir"), (r"\bSer\b", "Sir"), (r"ser_pent", "serpent"),
    (r"\bDAO\b", "dow"), (r"\bRPC\b", "R P C"), (r"\bUSDC\b", "U S D C"), (r"\bNonce\b", "Nonss"), (r"\bnonce\b", "nonss"),
    (r"HyperSync", "Hyper Sink"), (r"Lucía", "Loo-see-ah"), (r"\bbug\b", "bug"), (r"\"", ""),
]

def spoken(text):
    for pattern, sound in SAY:
        text = re.sub(pattern, sound, text)
    return text

def main():
    kokoro = Kokoro(sys.argv[1], sys.argv[2])
    lines = json.loads(subprocess.run(["node", "scripts/record-voices.ts"], cwd=ROOT, capture_output=True, text=True, check=True).stdout)
    CACHE.mkdir(parents=True, exist_ok=True)
    OUT.mkdir(parents=True, exist_ok=True)
    reels = {}
    for i, line in enumerate(lines):
        voice, speed, language, pitch = CAST[line["who"]]
        take = CACHE / f"{line['key']}-{voice}-{speed}-{pitch}.wav"
        if not take.exists():
            samples, rate = kokoro.create(spoken(line["text"]), voice=voice, speed=speed / pitch, lang=language)
            if pitch != 1.0:
                # Played faster or slower, like a tape.
                samples = np.interp(np.arange(0, len(samples), pitch), np.arange(len(samples)), samples)
            loud = np.abs(samples) > 0.01
            if loud.any():
                samples = samples[max(0, loud.argmax() - 600): len(samples) - max(0, loud[::-1].argmax() - 1800)]
            samples = samples * (0.12 / max(1e-4, np.sqrt(np.mean(samples ** 2))))
            samples = np.tanh(samples * 1.1) / 1.1
            sf.write(take, samples, rate)
            print(f"{i + 1}/{len(lines)}", line["who"], line["text"][:60], flush=True)
        reels.setdefault(line["reel"], []).append((line["key"], take))
    index = {}
    for reel, takes in reels.items():
        sound, at, cues = [], 0.0, {}
        for key, take in takes:
            samples, rate = sf.read(take)
            cues[key] = [round(at, 3), round(len(samples) / rate, 3)]
            sound += [samples, np.zeros(int(GAP * rate))]
            at += len(samples) / rate + int(GAP * rate) / rate
        sf.write(CACHE / f"{reel}.reel.wav", np.concatenate(sound), 24000)
        subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-i", CACHE / f"{reel}.reel.wav", "-ac", "1", "-b:a", "40k", OUT / f"{reel}.mp3"], check=True)
        index[reel] = cues
    (OUT / "voices.json").write_text(json.dumps(index, separators=(",", ":")))
    print(len(lines), "lines,", round(sum(c[1] for r in index.values() for c in r.values()) / 60, 1), "minutes")

main()
