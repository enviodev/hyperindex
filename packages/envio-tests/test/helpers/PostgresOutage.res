// A TCP proxy in front of the test Postgres that a test can take down and bring
// back, or slow down. While down it drops every connection it carries and
// accepts new ones only to close them straight away, as PgBouncer, a cloud SQL
// proxy or Docker's port proxy does in front of a restarting database.
//
// The port is fixed per file: `Scenario.it` takes it while vitest collects,
// before any hook could report a random one.
type t = {
  goDown: unit => unit,
  comeBack: unit => unit,
  // Cuts the connection that next sends a COMMIT, before the client hears
  // back. With `~deliver` the server gets the COMMIT and commits; without it the
  // COMMIT is dropped and the server rolls back. `~holdUntil` holds the
  // transaction open until the promise resolves, as a slow network would.
  // Either way the client only sees its connection go.
  cutNextCommit: (~deliver: bool, ~holdUntil: promise<unit>=?) => unit,
  // Holds every reply this long, in order, as a loaded database does.
  answerAfter: (~millis: int) => unit,
  // How many replies are held for that.
  answersHeld: unit => int,
  // From now on reads of `table` are answered in rounds: all of them together, once
  // nothing asks for another. How many rounds it takes is how often the indexer had
  // nothing to do but wait, however fast the machine is.
  answerReadsInRounds: (~table: string) => unit,
  // Answers reads as they come again, and returns the rounds since.
  endRounds: unit => int,
  // From now on what reads `table` by another field than its id is answered only once let
  // go, whatever else is answered before. They are after `millis` at the latest.
  holdFilterReads: (~table: string, ~millis: int=?) => unit,
  // The same for what reads it by its id.
  holdReadsById: (~table: string) => unit,
  // How many of them wait.
  readsHeld: unit => int,
  letReadsGo: unit => unit,
  close: unit => promise<unit>,
}

let start: (
  ~port: int,
  ~upstreamPort: int,
) => promise<t> = %raw(`async function (port, upstreamPort) {
  const net = await import("node:net");
  let isDown = false;
  let commitCut = null;
  let replyDelay = 0;
  let answersHeld = 0;
  let readTable = null;
  let rounds = 0;
  let isHoldingReads = false;
  let holdsThoseById = false;
  // Reads sent and not answered yet, by connection: what the server replied so far.
  const heldReads = new Map();
  let quietChecks = 0;
  const answerHeldReads = () => {
    const released = [...heldReads.values()];
    heldReads.clear();
    for (const replies of released) for (const reply of replies) reply();
  };
  let letGoTimer;
  const letReadsGo = () => {
    clearTimeout(letGoTimer);
    readTable = null;
    isHoldingReads = false;
    answerHeldReads();
  };
  // Long enough for whatever the indexer still does without an answer. Checks are counted, not
  // time: a process that was paused still gets to ask between them.
  const checksOfQuiet = 10;
  const roundTimer = setInterval(() => {
    if (isHoldingReads) return;
    const isAnswered = [...heldReads.values()].every((replies) => replies.length > 0);
    if (heldReads.size === 0 || !isAnswered || ++quietChecks < checksOfQuiet) return;
    quietChecks = 0;
    rounds++;
    answerHeldReads();
  }, 5);
  // The statements the client's messages prepare and run: 'P' (Parse) carries a name and
  // its text, 'B' (Bind) a portal's name and the statement's. Returns the bytes of a
  // message whose end is still to come.
  const eachStatement = (bytes, onPrepared, onRun) => {
    let at = 0;
    while (at + 5 <= bytes.length) {
      const end = at + 1 + bytes.readInt32BE(at + 1);
      if (end > bytes.length) break;
      const kind = String.fromCharCode(bytes[at]);
      if (kind === "P" || kind === "B") {
        const [first, second] = bytes.toString("latin1", at + 5, end).split("\0");
        if (kind === "P") onPrepared(first, second);
        else onRun(second);
      }
      at = end;
    }
    return bytes.subarray(at);
  };
  // A simple-query COMMIT as the wire carries it: 'Q', length, text, NUL.
  const commitMessage = Buffer.concat([Buffer.from("Q"), Buffer.from([0, 0, 0, 11]), Buffer.from("COMMIT\0")]);
  const sockets = new Set();
  const track = (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => socket.destroy());
  };
  const server = net.createServer((client) => {
    track(client);
    if (isDown) {
      client.destroy();
      return;
    }
    const upstream = net.connect(upstreamPort, "127.0.0.1");
    track(upstream);
    const closeUpstream = () => upstream.destroy();
    client.on("close", closeUpstream);
    upstream.on("close", () => client.destroy());
    let isCut = false;
    // Each reply waits for the one before it, so a change of delay can't
    // reorder the stream.
    let replies = Promise.resolve();
    const statements = new Map();
    let hasStarted = false;
    let unfinished = Buffer.alloc(0);
    const reply = (chunk) => {
      const dueAt = Date.now() + replyDelay;
      answersHeld++;
      replies = replies
        .then(() => {
          const wait = dueAt - Date.now();
          return wait > 0 ? new Promise((resolve) => setTimeout(resolve, wait)) : undefined;
        })
        .then(() => {
          answersHeld--;
          return isCut || client.write(chunk);
        });
    };
    upstream.on("data", (chunk) => {
      const held = heldReads.get(client);
      if (held) held.push(() => reply(chunk));
      else reply(chunk);
    });
    client.on("data", (chunk) => {
      if (commitCut && chunk.includes(commitMessage)) {
        const { deliver, holdUntil } = commitCut;
        commitCut = null;
        isCut = true;
        // The upstream outlives the client here, so the COMMIT reaches the server.
        client.off("close", closeUpstream);
        client.destroy();
        const settle = () => (deliver ? upstream.end(chunk) : upstream.destroy());
        if (holdUntil) holdUntil.then(settle);
        else settle();
        return;
      }
      // The first message has no kind.
      if (hasStarted) {
        unfinished = eachStatement(
          Buffer.concat([unfinished, chunk]),
          (name, text) => statements.set(name, text),
          (name) => {
            const text = statements.get(name);
            if (readTable === null || !text?.startsWith("SELECT") || !text.includes('"' + readTable + '"')) return;
            if (isHoldingReads && text.slice(text.indexOf("WHERE")).includes('"id"') !== holdsThoseById) return;
            quietChecks = 0;
            if (!heldReads.has(client)) heldReads.set(client, []);
          },
        );
      }
      hasStarted = true;
      upstream.write(chunk);
    });
    client.on("close", () => heldReads.delete(client));
  });
  await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));
  return {
    goDown: () => {
      isDown = true;
      for (const socket of sockets) socket.destroy();
    },
    comeBack: () => {
      isDown = false;
    },
    cutNextCommit: (deliver, holdUntil) => {
      commitCut = { deliver, holdUntil };
    },
    answerAfter: (millis) => {
      replyDelay = millis;
    },
    answersHeld: () => answersHeld,
    answerReadsInRounds: (table) => {
      readTable = table;
      rounds = 0;
    },
    endRounds: () => {
      readTable = null;
      return rounds;
    },
    holdFilterReads: (table, millis) => {
      clearTimeout(letGoTimer);
      if (millis !== undefined) letGoTimer = setTimeout(letReadsGo, millis);
      readTable = table;
      isHoldingReads = true;
      holdsThoseById = false;
    },
    holdReadsById: (table) => {
      readTable = table;
      isHoldingReads = true;
      holdsThoseById = true;
    },
    readsHeld: () => heldReads.size,
    letReadsGo,
    close: () =>
      new Promise((resolve) => {
        clearInterval(roundTimer);
        clearTimeout(letGoTimer);
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      }),
  };
}`)

// In front of the test Postgres while the suite runs.
let serveDuringSuite = (~port) => {
  let proxy = ref(None)
  Vitest.Async.beforeAll(async () =>
    proxy := Some(await start(~port, ~upstreamPort=TestEnv.read().pgPort))
  )
  Vitest.Async.afterAll(async () =>
    switch proxy.contents {
    | Some(proxy) => await proxy.close()
    | None => ()
    }
  )
  () => proxy.contents->Option.getOrThrow(~message="the Postgres proxy was never started")
}
