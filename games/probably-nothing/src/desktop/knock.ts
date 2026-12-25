/** Wood on wood. The game's own sounds aren't here yet. */
export function knock(sound: AudioContext, pitch: number): void {
  const now = sound.currentTime;
  const [tone, volume] = [sound.createOscillator(), sound.createGain()];
  tone.frequency.setValueAtTime(pitch, now);
  tone.frequency.exponentialRampToValueAtTime(pitch / 2.4, now + 0.09);
  volume.gain.setValueAtTime(0.3, now);
  volume.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
  tone.connect(volume).connect(sound.destination);
  tone.start(now);
  tone.stop(now + 0.17);
}
