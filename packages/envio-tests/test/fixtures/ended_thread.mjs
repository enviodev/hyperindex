// Ends threads while storage still answers what they asked, and stays until the
// answers are in.
import { isMainThread, parentPort, Worker } from "node:worker_threads";

if (isMainThread) {
  const threads = Array.from({ length: 4 }, () => new Worker(new URL(import.meta.url)));
  await Promise.all(
    threads.map(async (thread) => {
      await new Promise((resolve, reject) => thread.on("message", resolve).on("error", reject));
      await thread.terminate();
    }),
  );
  await new Promise((resolve) => setTimeout(resolve, 1000));
  console.log("Every thread ended.");
} else {
  const { client } = await import("../helpers/TestPgSchema.res.mjs");
  const { queryForTests } = await import("../../node_modules/envio/src/storage/db/Sql.res.mjs");
  const sql = client();
  await queryForTests(sql, "SELECT 1;");
  for (let i = 0; i < 50; i++) {
    void queryForTests(sql, "SELECT pg_sleep(0.01);");
  }
  parentPort.postMessage("asked");
}
