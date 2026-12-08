import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { windows, writeNodeTool } from "./fixtures/executables.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CLI = path.join(ROOT, "bin/awb.mjs");
const INSTALLED_SCRIPTS = path.join(ROOT, "skills/workbench-setup/scripts");
const makeSnapshot = (generation = 1) => Buffer.from(JSON.stringify({ schema: "ostrom-roster/v1", generation,
  as_of: "2026-12-08T00:00:00Z", generated_at: "2026-12-08T00:00:00Z", lanes: [] }));

test("public awb sync command passes exact ETag, preserves bytes, and reports failures", { skip: windows }, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "awb-sync-cli-"));
  const bin = path.join(home, "bin");
  fs.mkdirSync(bin);
  const log = path.join(home, "ostrom-args.json");
  writeNodeTool(bin, "ostrom", `
import fs from "node:fs";
fs.writeFileSync(process.env.AWB_TEST_ARGS, JSON.stringify(process.argv.slice(2)));
const code = Number(process.env.AWB_TEST_EXIT || 0);
if (code === 0) process.stdout.write(Buffer.from(process.env.AWB_TEST_BYTES, "base64"));
process.exit(code);
`);
  const baseEnv = { ...process.env, PATH: [bin, path.dirname(process.execPath)].join(path.delimiter), AWB_TEST_ARGS: log,
    T3CODE_HOME: path.join(home, ".t3") };
  const installed = path.join(home, ".agents/skills/workbench-setup/scripts");
  fs.mkdirSync(path.dirname(installed), { recursive: true });
  fs.symlinkSync(INSTALLED_SCRIPTS, installed, "dir");
  fs.mkdirSync(path.join(baseEnv.T3CODE_HOME, "userdata"), { recursive: true });
  fs.writeFileSync(path.join(baseEnv.T3CODE_HOME, "userdata/environment-id"), "env-local\n");
  const run = (extra = {}) => spawnSync(process.execPath, [CLI, "--home", home, "sync"], { encoding: "utf8", env: { ...baseEnv, ...extra } });
  try {
    const bytes = makeSnapshot();
    const first = run({ AWB_TEST_BYTES: bytes.toString("base64") });
    assert.equal(first.status, 0, first.stderr);
    assert.deepEqual(fs.readFileSync(path.join(home, ".local/state/agent-workbench/roster.json")), bytes);
    assert.deepEqual(JSON.parse(fs.readFileSync(log, "utf8")), ["roster", "snapshot"]);
    const unchanged = run({ AWB_TEST_EXIT: "3" });
    assert.equal(unchanged.status, 0, unchanged.stderr);
    assert.deepEqual(JSON.parse(fs.readFileSync(log, "utf8")), ["roster", "snapshot", "--if-none-match", '"ostrom-roster-v1-1"']);
    const failure = run({ AWB_TEST_EXIT: "1" });
    assert.equal(failure.status, 1);
    assert.match(failure.stderr, /transport, timeout, HTTP, or size limit/);
    assert.deepEqual(fs.readFileSync(path.join(home, ".local/state/agent-workbench/roster.json")), bytes);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("public awb mode command writes selected-home identity state", { skip: windows }, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "awb-mode-cli-"));
  const installed = path.join(home, ".agents/skills/workbench-setup/scripts");
  fs.mkdirSync(path.dirname(installed), { recursive: true });
  fs.symlinkSync(INSTALLED_SCRIPTS, installed, "dir");
  try {
    const roster = path.join(home, ".local/state/agent-workbench/roster.json");
    fs.mkdirSync(path.dirname(roster), { recursive: true });
    fs.writeFileSync(roster, makeSnapshot());
    const result = spawnSync(process.execPath, [CLI, "--home", home, "mode", "roster"], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /lane identity mode: roster/);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(path.dirname(roster), "identity-mode.json"), "utf8")).mode, "roster");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
