// Stands in for a forked indexer process. Its first argument picks how it
// ends, by its first chain, so a supervisor's handling of a clean finish and of
// a failure can both be driven with real processes. Its second says whether it
// reports having arrived at the head.
import net from "node:net";

const settings = JSON.parse(process.env.ENVIO_INTERNAL_WORKER);
const [modes, arrived] = process.argv.slice(2);
const mode = JSON.parse(modes)[settings.chainIds[0]] ?? "report";

// The worker's end of the supervisor's socket pair, inherited on fd 3.
const supervisor = new net.Socket({ fd: 3, readable: true, writable: true });

// A real worker reports on a timer; the fixture reports once, as soon as it is
// connected, since nothing tells it when its supervisor is listening.
const reported = new Promise((resolve) =>
  supervisor.write(
    JSON.stringify({
      kind: "snapshot",
      // Opaque to the supervisor: what the worker was told, which is the whole
      // of what a worker is told before it starts.
      snapshot: JSON.stringify({
        settings,
        logFile: process.env.LOG_FILE,
        pid: process.pid,
      }),
      // The one reading the supervisor's barrier asks each worker for.
      hasArrivedAtHead: arrived === "true",
    }) + "\n",
    resolve,
  ),
);
await reported;

if (mode === "succeed") process.exit(0);
if (mode === "fail") process.exit(1);

// Ends the same way "succeed" does, but late enough for a supervisor to have
// taken its report.
if (mode === "succeed-later") setTimeout(() => process.exit(0), 60);

// Writes across chunk boundaries the way a real process does: a pipe hands the
// supervisor whatever has been flushed, not whole lines.
if (mode === "print") {
  process.stdout.write("first line\nsecond ");
  process.stderr.write("from stderr\n");
  process.stdout.write("line\n");
  setTimeout(() => process.exit(0), 50);
}

// Leaves behind a process holding its output pipes open, as a handler that
// starts a helper process can, so the pipes outlive the worker. Prints the
// helper's pid for the test to clean up.
if (mode === "orphan") {
  const { spawn } = await import("node:child_process");
  const helper = spawn(process.execPath, ["-e", "setTimeout(() => {}, 20000)"], {
    stdio: ["ignore", "inherit", "inherit"],
    detached: true,
  });
  helper.unref();
  process.stdout.write(`helper ${helper.pid}\n`);
  setTimeout(() => process.exit(0), 50);
}

// Ends only once the supervisor releases it, so a run that reaches its end is a
// run whose barrier opened. Reads whole lines, as a real worker does, so a
// release split across chunks counts and any other message doesn't.
if (mode === "await-release") {
  let buffered = "";
  supervisor.on("data", (chunk) => {
    buffered += chunk;
    const lines = buffered.split("\n");
    buffered = lines.pop();
    if (lines.some((line) => JSON.parse(line).kind === "release-realtime")) process.exit(0);
  });
}

// "report" and "linger" wait to be stopped: the open socket keeps them up.
