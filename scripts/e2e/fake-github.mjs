#!/usr/bin/env node
// Stands for the two GitHub API answers the updater asks for. fake-github.mjs <port> <bare repository>
// "main" is whatever the local remote holds, and its CI run is reported green.
import { spawnSync } from "node:child_process";
import http from "node:http";
const [port, remote] = process.argv.slice(2);
http.createServer((req, res) => {
  const sha = spawnSync("git", ["-C", remote, "rev-parse", "main"], { encoding: "utf8" }).stdout.trim();
  const body = /\/commits\/main$/.test(req.url) ? { sha, html_url: "http://127.0.0.1/commit" }
    : /\/actions\/runs\?/.test(req.url) ? { workflow_runs: [{ name: "CI", head_sha: sha, conclusion: "success" }] } : null;
  res.writeHead(body ? 200 : 404, { "content-type": "application/json" });
  res.end(JSON.stringify(body ?? { message: "Not Found" }));
}).listen(Number(port), "127.0.0.1");
