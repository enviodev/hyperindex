// Where indexers bring things. Each run gets an address of its own that nobody can guess, on a port
// only this machine can reach.
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

const MAX_BODY_BYTES = 10_000;

/** Returns whether somebody opened. If not, the postman comes back. */
type Answer = (parcel: Record<string, unknown>) => boolean;

export class Doorstep {
  private doors = new Map<string, Answer>();
  private server: Promise<Server> | null = null;

  /** The address to bring things to. */
  async open(answer: Answer): Promise<string> {
    this.server ??= this.listen();
    const { port } = (await this.server).address() as AddressInfo;
    const path = `/${randomUUID()}`;
    this.doors.set(path, answer);
    return `http://127.0.0.1:${port}${path}`;
  }

  close(address: string): void {
    this.doors.delete(new URL(address).pathname);
  }

  private listen(): Promise<Server> {
    const server = createServer(async (request, response) => {
      const answer = this.doors.get(request.url ?? "");
      let status = 404;
      if (answer && request.method === "POST") {
        let body = "";
        for await (const chunk of request) if ((body += chunk).length > MAX_BODY_BYTES) break;
        try {
          status = answer(JSON.parse(body)) ? 200 : 503;
        } catch {
          status = 400;
        }
      }
      response.writeHead(status).end();
    });
    // It must not keep a script running that is otherwise finished.
    server.unref();
    return new Promise((done, fail) => {
      server.once("error", fail);
      server.listen(0, "127.0.0.1", () => done(server));
    });
  }
}
