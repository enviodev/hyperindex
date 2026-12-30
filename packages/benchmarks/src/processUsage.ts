// CPU time and memory of an indexer and the processes it started, from Linux's /proc.

import { readFileSync, readdirSync } from "node:fs";

/// USER_HZ, which Linux fixes at 100 for what it reports to programs.
const ticksPerSecond = 100;

/// Calls `read` for each process of the tree that is still there, and adds up what it returns.
const sumOfTree = (root: number, read: (pid: number) => number): number => {
  let total = 0;
  const pids = [root];
  for (const pid of pids) {
    try {
      total += read(pid);
      for (const thread of readdirSync(`/proc/${pid}/task`)) {
        const children = readFileSync(`/proc/${pid}/task/${thread}/children`, "utf8");
        pids.push(...children.split(" ").filter(Boolean).map(Number));
      }
    } catch {
      // It ended while being read.
    }
  }
  return total;
};

/// Includes children that ended already.
export const cpuSeconds = (root: number): number =>
  sumOfTree(root, (pid) => {
    const fields = readFileSync(`/proc/${pid}/stat`, "utf8").split(") ").at(-1)!.split(" ");
    return fields.slice(11, 15).reduce((sum, value) => sum + Number(value), 0) / ticksPerSecond;
  });

export const residentMegabytes = (root: number): number =>
  sumOfTree(root, (pid) => Number(/VmRSS:\s+(\d+)/.exec(readFileSync(`/proc/${pid}/status`, "utf8"))![1]) / 1024);
