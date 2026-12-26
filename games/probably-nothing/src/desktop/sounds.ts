// What is heard before the game's own sounds are here.

/** Wood on wood. */
export function knock(to: AudioNode, pitch: number): void {
  const sound = to.context;
  const now = sound.currentTime;
  const [tone, volume] = [sound.createOscillator(), sound.createGain()];
  tone.frequency.setValueAtTime(pitch, now);
  tone.frequency.exponentialRampToValueAtTime(pitch / 2.4, now + 0.09);
  volume.gain.setValueAtTime(0.3, now);
  volume.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
  tone.connect(volume).connect(to);
  tone.start(now);
  tone.stop(now + 0.17);
}
/** The first notes of the tune, on small bells: one for each of these seconds from now. */
export function chime(to: AudioNode, seconds: readonly number[]): void {
  const sound = to.context;
  for (const [i, after] of seconds.entries()) {
    const at = sound.currentTime + after;
    const hertz = [392, 523.25, 659.25, 783.99, 1046.5][i % 5]!;
    for (const [ratio, share, ring] of [[1, 0.2, 1.3], [2, 0.05, 0.7], [6.27, 0.016, 0.09]] as const) {
      const [tone, volume] = [sound.createOscillator(), sound.createGain()];
      tone.frequency.setValueAtTime(hertz * ratio, at);
      volume.gain.setValueAtTime(0.0001, at);
      volume.gain.linearRampToValueAtTime(share, at + 0.004);
      volume.gain.exponentialRampToValueAtTime(0.0001, at + ring);
      tone.connect(volume).connect(to);
      tone.start(at);
      tone.stop(at + ring + 0.05);
    }
  }
}
