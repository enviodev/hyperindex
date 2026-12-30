// A proxy in front of Postgres that holds every answer and every request back, as a database on
// another machine would. Its arguments are the host and port of Postgres and the milliseconds.

import net from "node:net";

const [host, port, delayMillis] = [process.argv[2]!, Number(process.argv[3]), Number(process.argv[4])];

const pipeLate = (from: net.Socket, to: net.Socket) => {
  // Timers alone would let two chunks overtake each other.
  const waiting: { due: number; chunk: Buffer }[] = [];
  const flush = () => {
    while (waiting.length > 0 && waiting[0]!.due <= performance.now()) to.write(waiting.shift()!.chunk);
    if (waiting.length > 0) setTimeout(flush, Math.max(0, waiting[0]!.due - performance.now()));
  };
  from.on("data", (chunk) => {
    waiting.push({ due: performance.now() + delayMillis, chunk });
    if (waiting.length === 1) setTimeout(flush, delayMillis);
  });
  from.on("close", () => setTimeout(() => to.destroy(), delayMillis + 5));
  from.on("error", () => to.destroy());
};

const server = net.createServer({ noDelay: true }, (client) => {
  const database = net.connect({ host, port, noDelay: true });
  pipeLate(client, database);
  pipeLate(database, client);
});
server.listen(0, "127.0.0.1", () => process.send!((server.address() as net.AddressInfo).port));
process.on("disconnect", () => process.exit());
