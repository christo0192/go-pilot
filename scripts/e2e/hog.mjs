#!/usr/bin/env node
// Stands for a build or a test run. hog.mjs <MB> <seconds> [workers]
// Takes that much real memory (every page is written), holds it, prints HOGDONE. With workers: that many copies at once.
import { spawn } from "node:child_process";
const [mb, seconds, workers] = process.argv.slice(2).map(Number);
if (workers) {
  const codes = await Promise.all(Array.from({ length: workers }, () => new Promise((done) =>
    spawn(process.execPath, [import.meta.filename, mb, seconds], { stdio: "ignore" }).on("exit", (code, signal) => done(signal ?? code)))));
  console.log(`WORKERSDONE finished=${codes.filter((c) => c === 0).length} stopped=${codes.filter((c) => c !== 0).length}`);
} else {
  const held = [];
  for (let have = 0; have < mb; have += 16) held.push(Buffer.alloc(16 << 20, 1));
  setTimeout(() => console.log(`HOGDONE ${held.length * 16}`), seconds * 1000);
}
