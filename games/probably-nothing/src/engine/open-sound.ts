/** Has to be called inside of a press, or the browser keeps it quiet. One that can't make sounds gets something that takes every order and makes none, so the game is played without. */
export function openSound(): AudioContext {
  let context: AudioContext;
  try {
    context = new AudioContext({ latencyHint: "interactive" });
  } catch (error) {
    // Nothing is wrong with the game, so this is no error of it.
    console.info("This browser makes no sounds, so the game is played without.", error);
    return silence() as AudioContext;
  }
  // No frame says that the wagon has stopped while nobody is looking, so everything stops.
  let wasRunning = false;
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      wasRunning = context.state === "running";
      if (wasRunning) void context.suspend();
    } else if (wasRunning) void context.resume();
  });
  void context.resume();
  return context;
}

/** Everything that there is on a sound, a node, a setting or a recording is another of these. */
function silence(): unknown {
  const nothing: unknown = new Proxy(() => {}, {
    apply: () => nothing,
    get: (_, name) => {
      switch (name) {
        // Or it would be waited for.
        case "then": return undefined;
        case "state": return "suspended";
        case "sampleRate": return 8000;
        case "currentTime": return performance.now() / 1000;
        case "length": case "duration": case "value": return 0;
        case "getChannelData": return () => new Float32Array(0);
        case Symbol.toPrimitive: return () => 0;
        default: return nothing;
      }
    },
    set: () => true,
  });
  return nothing;
}
