import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { npmInvocation } from "../skills/workbench-setup/scripts/cli.mjs";

const candidateSha = "646e25fe24509e5f2f09cd86f503e7d945357ccc";
const candidate = path.resolve(process.env.CANDIDATE_DIR ?? "candidate");
const root = fs.realpathSync(candidate);
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "awb-release-candidate-"));
const tarball = path.join(temp, "awb-0.3.0.tgz");
const passed = [];

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: "utf8", ...options });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, [command, ...args, result.stdout, result.stderr].join("\n"));
  return result.stdout.trim();
}
function npm(command, args, options = {}) {
  return run(...npmInvocation(command, args), options);
}
function home(name) {
  const selected = path.join(temp, name);
  fs.mkdirSync(selected, { recursive: true });
  return selected;
}
function homeEnv(selected, extra = {}) {
  return { ...process.env, HOME: selected, USERPROFILE: selected,
    npm_config_cache: path.join(temp, "npm-cache-" + path.basename(selected)), ...extra };
}
function setup(tgz, selected, env) {
  return npm("npx", ["--yes", "--package", tgz, "awb", "setup", "--home", selected], { env, cwd: temp });
}
function verifyManagedSetup(selected, env) {
  const status = JSON.parse(run(process.execPath,
    [path.join(root, "bin/awb.mjs"), "status", "--home", selected, "--json"], { env }));
  assert.equal(status.hooks[".*"], "applied");
  assert.equal(status.codex_hooks["^exec_command$"], "applied");
  const shared = fs.readFileSync(path.join(selected, ".agents/AGENTS.md"), "utf8");
  assert.match(shared, /Follow the user's current goal/);
  const codex = fs.readFileSync(path.join(selected, ".codex/AGENTS.md"), "utf8");
  assert.match(codex, /Follow the user's current goal/);
  const claude = fs.readFileSync(path.join(selected, ".claude/CLAUDE.md"), "utf8");
  assert.match(claude, /\.agents\/AGENTS\.md/);
  return status;
}
function assertNoManagedHook(file, matcher) {
  if (!fs.existsSync(file)) return;
  const config = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal((config.hooks?.PreToolUse ?? []).some((entry) => entry.matcher === matcher), false,
    `managed hook ${matcher} remains in ${file}`);
  assert.doesNotMatch(JSON.stringify(config.hooks ?? {}), /workbench\.mjs|agent-workbench/,
    `managed hook command remains in ${file}`);
}
function step(name, fn) {
  fn();
  passed.push(name);
  console.log(`PASS ${name}`);
}

try {
  assert.equal(run("git", ["rev-parse", "HEAD"], { cwd: root }), candidateSha,
    "candidate checkout must be the assigned #356 SHA");
  const packageInfo = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  assert.equal(packageInfo.version, "0.3.0");
  const [packed] = JSON.parse(npm("npm", ["pack", "--json", "--pack-destination", temp], { cwd: root }));
  fs.renameSync(path.join(temp, packed.filename), tarball);
  const bytes = fs.readFileSync(tarball);
  const digest = createHash("sha256").update(bytes).digest("hex");
  console.log(`PACK_INPUT candidate=${candidateSha} version=${packageInfo.version} sha256=${digest}`);
  console.log(`HARNESS_SOURCE ${path.resolve(".github/validate-release-candidate.mjs")}`);

  const setupHome = home("npx-setup-home");
  const setupEnv = homeEnv(setupHome);
  step("1 npx packed candidate setup", () => setup(tarball, setupHome, setupEnv));

  const globalPrefix = path.join(temp, "global");
  const globalEnv = homeEnv(home("global-install-home"), { npm_config_prefix: globalPrefix });
  step("2 global npm install and awb --version", () => {
    npm("npm", ["i", "-g", tarball], { env: globalEnv });
    const binDir = process.platform === "win32" ? globalPrefix : path.join(globalPrefix, "bin");
    const key = Object.keys(globalEnv).find((item) => item.toLowerCase() === "path") ?? "PATH";
    globalEnv[key] = [binDir, globalEnv[key]].filter(Boolean).join(path.delimiter);
    assert.equal(run("awb --version", [], { env: globalEnv, shell: true }), "0.3.0");
  });

  step("3 managed instructions and Claude/Codex hook registration", () => verifyManagedSetup(setupHome, setupEnv));

  step("4 installed Claude and Codex hook smoke checks", () => {
    const env = homeEnv(home("hook-smoke-home"));
    run(process.execPath, [path.resolve(".github/validate.mjs"), "packed-smoke", tarball], { env, cwd: root });
  });

  const upgradeHome = home("upgrade-home");
  const upgradePrefix = path.join(temp, "upgrade-global");
  const upgradeEnv = homeEnv(upgradeHome, { npm_config_prefix: upgradePrefix });
  const upgradeBin = process.platform === "win32" ? upgradePrefix : path.join(upgradePrefix, "bin");
  const upgradePathKey = Object.keys(upgradeEnv).find((item) => item.toLowerCase() === "path") ?? "PATH";
  upgradeEnv[upgradePathKey] = [upgradeBin, upgradeEnv[upgradePathKey]].filter(Boolean).join(path.delimiter);
  step("5 npm v0.2.73 setup, candidate upgrade, personal text preserved", () => {
    npm("npm", ["i", "-g", "@onsager/awb@0.2.73"], { env: upgradeEnv, cwd: temp });
    assert.equal(run("awb --version", [], { env: upgradeEnv, shell: true }), "0.2.73");
    run("awb", ["setup", "--home", upgradeHome], { env: upgradeEnv, shell: true });
    const shared = path.join(upgradeHome, ".agents/AGENTS.md");
    const personal = "PERSONAL RELEASE CHECK\nkeep these bytes exactly: \u03bb\r\n";
    fs.appendFileSync(shared, personal);
    npm("npm", ["i", "-g", tarball], { env: upgradeEnv, cwd: temp });
    assert.equal(run("awb --version", [], { env: upgradeEnv, shell: true }), "0.3.0");
    run("awb", ["setup", "--home", upgradeHome], { env: upgradeEnv, shell: true });
    verifyManagedSetup(upgradeHome, upgradeEnv);
    assert.ok(fs.readFileSync(shared).includes(Buffer.from(personal)));
  });

  step("6 uninstall removes managed content and preserves personal text", () => {
    const shared = path.join(upgradeHome, ".agents/AGENTS.md");
    const personal = Buffer.from("PERSONAL RELEASE CHECK\nkeep these bytes exactly: \u03bb\r\n");
    run(process.execPath, [path.join(root, "bin/awb.mjs"), "uninstall", "--home", upgradeHome], { env: upgradeEnv });
    const after = fs.readFileSync(shared);
    assert.ok(after.includes(personal));
    assert.doesNotMatch(after.toString("utf8"), /Follow the user's current goal/);
    const claudeInstructions = path.join(upgradeHome, ".claude/CLAUDE.md");
    if (fs.existsSync(claudeInstructions)) {
      assert.doesNotMatch(fs.readFileSync(claudeInstructions, "utf8"), /\.agents\/AGENTS\.md/);
    }
    assertNoManagedHook(path.join(upgradeHome, ".codex/hooks.json"), "^exec_command$");
    assertNoManagedHook(path.join(upgradeHome, ".claude/settings.json"), ".*");
  });

  assert.equal(createHash("sha256").update(fs.readFileSync(tarball)).digest("hex"), digest,
    "packed candidate changed during validation");
  console.log(`PASS pack SHA256 remains ${digest}`);
  if (process.env.GITHUB_STEP_SUMMARY) {
    const labels = [
      "npx packed setup", "global install + awb --version", "managed instructions + hook registration",
      "installed Claude/Codex hook smoke", "0.2.73 upgrade preserves personal bytes", "uninstall removes managed content",
    ];
    const osName = process.env.RUNNER_OS ?? process.platform;
    const summary = [
      `## AWB 0.3.0 candidate proof — ${osName}`,
      "",
      `Pack input SHA: \`${candidateSha}\`; tarball SHA-256: \`${digest}\`.",
      "",
      "| Gate | Result |",
      "| --- | --- |",
      ...labels.map((label, index) => `| ${label} | ${passed[index] ? "PASS" : "FAIL"} |`),
      "",
    ].join("\n");
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
  }
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
