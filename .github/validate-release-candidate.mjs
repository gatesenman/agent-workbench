import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { npmInvocation } from "../skills/workbench-setup/scripts/cli.mjs";
import { launcherName, runLauncher } from "../tests/fixtures/executables.mjs";

const candidate = path.resolve("candidate");
const previous = path.resolve("previous");
const candidateVersion = "0.3.0";
const previousVersion = "0.2.73";
const packageDir = path.resolve("release-package");
const tarball = path.join(packageDir, "awb-0.3.0.tgz");
const metadata = path.join(packageDir, "metadata.json");
const pinnedSkills = new URL("./install-pinned-release-skills.mjs", import.meta.url);
const skillsCommand = "node ./install-pinned-release-skills.mjs";
const personal = Buffer.from("PERSONAL RELEASE CHECK\nkeep these bytes exactly: \u03bb\r\n");
const gates = [
  "Isolated npx setup from the packed candidate",
  "Separate global npm tarball install and awb --version",
  "Fresh Claude and Codex instructions and hook registration",
  "Installed Claude and Codex hook behavior",
  "Registry 0.2.73 setup and candidate upgrade preserve personal bytes",
  "Installed CLI uninstall removes managed setup and preserves personal bytes",
];
const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const readDigest = () => createHash("sha256").update(fs.readFileSync(tarball)).digest("hex");

function run(command, args, options = {}, spawn = spawnSync) {
  const invocation = JSON.stringify([command, ...args]);
  console.log(invocation);
  const result = spawn(command, args, { encoding: "utf8", ...options });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, [invocation, result.stdout, result.stderr].join("\n"));
  return result.stdout.trim();
}

function npm(command, args, options) {
  const [executable, parameters] = npmInvocation(command, args);
  return run(executable, parameters, options);
}

function verifyCheckout(checkout, sha, version) {
  assert.match(sha, /^[a-f0-9]{40}$/);
  assert.equal(run("git", ["rev-parse", "HEAD"], { cwd: checkout }), sha);
  assert.equal(readJson(path.join(checkout, "package.json")).version, version);
  console.log(`Pinned input ${version} ${sha}`);
}

function verifyManaged(home, launcher, checkout, version) {
  const status = JSON.parse(launcher("status", "--json"));
  assert.equal(status.installed_release, version);
  assert.equal(status.available_release, version);
  assert.equal(status.hooks[".*"], "applied");
  assert.equal(status.codex_hooks["^exec_command$"], "applied");
  const state = readJson(path.join(home, ".local/state/agent-workbench/state.json"));
  assert.equal(state.release, version);
  const installer = "skills/workbench-setup/scripts/workbench.mjs";
  assert.deepEqual(fs.readFileSync(path.join(home, ".agents", installer)),
    fs.readFileSync(path.join(checkout, installer)), "installed setup script must match the pinned checkout");
  const shared = fs.readFileSync(path.join(home, ".agents/AGENTS.md"), "utf8");
  assert.match(shared, /<!-- BEGIN agent-workbench -->/);
  assert.equal(fs.readFileSync(path.join(home, ".codex/AGENTS.md"), "utf8"), shared);
  assert.match(fs.readFileSync(path.join(home, ".claude/CLAUDE.md"), "utf8"), /@~\/\.agents\/AGENTS\.md/);
  console.log(`Verified installed setup release ${status.installed_release} and ${status.private_bytes} personal bytes`);
  return status;
}

function verifyUninstalled(home) {
  for (const file of [".agents/AGENTS.md", ".codex/AGENTS.md"]) {
    assert.deepEqual(fs.readFileSync(path.join(home, file)), personal);
  }
  for (const file of [
    ".claude/CLAUDE.md", ".local/state/agent-workbench/state.json", ".local/state/agent-workbench/workers.json",
  ]) {
    assert.equal(fs.existsSync(path.join(home, file)), false, `managed file remains: ${file}`);
  }
  for (const file of [".claude/settings.json", ".codex/hooks.json"]) {
    const target = path.join(home, file);
    if (!fs.existsSync(target)) continue;
    for (const entries of Object.values(readJson(target).hooks ?? {})) {
      assert.deepEqual(entries, [], `managed hooks remain in ${file}`);
    }
  }
}

function fixture(temp, name) {
  const home = path.join(temp, name, "home");
  const cwd = path.join(temp, name, "project");
  fs.mkdirSync(path.join(home, ".claude"), { recursive: true });
  fs.mkdirSync(path.join(home, ".codex"));
  fs.mkdirSync(cwd, { recursive: true });
  fs.writeFileSync(path.join(cwd, "package.json"), JSON.stringify({ private: true }));
  fs.copyFileSync(pinnedSkills, path.join(cwd, "install-pinned-release-skills.mjs"));
  const env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    CODEX_HOME: path.join(home, ".codex"),
    CLAUDE_CONFIG_DIR: path.join(home, ".claude"),
    XDG_CONFIG_HOME: path.join(home, ".config"),
    XDG_STATE_HOME: path.join(home, ".local/state"),
    XDG_DATA_HOME: path.join(home, ".local/share"),
    XDG_CACHE_HOME: path.join(home, ".cache"),
    APPDATA: path.join(home, "AppData/Roaming"),
    LOCALAPPDATA: path.join(home, "AppData/Local"),
    npm_config_cache: path.join(home, ".npm"),
    npm_config_userconfig: path.join(home, ".npmrc"),
  };
  for (const key of ["AGENT_WORKBENCH_STATE_HOME", "T3CODE_HOME", "T3CODE_THREAD_ID"]) delete env[key];
  return { home, cwd, env };
}

function globalLauncher({ cwd, env }, prefix) {
  env.npm_config_prefix = prefix;
  const bin = process.platform === "win32" ? prefix : path.join(prefix, "bin");
  const pathKey = Object.keys(env).find((key) => key.toLowerCase() === "path");
  env[pathKey] = bin + path.delimiter + env[pathKey];
  return (...args) => run(path.join(bin, launcherName("awb")), args, { cwd, env }, runLauncher);
}

function prove(sha, previousSha) {
  const results = gates.map(() => "Pending");
  let digest;
  let temp;
  function gate(number, proof) {
    console.log(`::group::${number}. ${gates[number - 1]}`);
    try {
      proof();
      results[number - 1] = "PASS";
      console.log("PASS");
    } catch (error) {
      results[number - 1] = "FAIL";
      throw error;
    } finally {
      console.log("::endgroup::");
    }
  }

  try {
    const expectedDigest = process.env.AWB_TARBALL_SHA256;
    const artifactId = process.env.AWB_ARTIFACT_ID;
    assert.match(expectedDigest, /^[a-f0-9]{64}$/);
    assert.match(artifactId, /^\d+$/);
    digest = readDigest();
    assert.equal(digest, expectedDigest, "downloaded tarball differs from the Ubuntu pack output");
    assert.deepEqual(readJson(metadata), { candidate: sha, version: candidateVersion, sha256: digest });
    console.log(`Verified run ${process.env.GITHUB_RUN_ID}, artifact ${artifactId}, tarball SHA-256 ${digest}`);
    verifyCheckout(candidate, sha, candidateVersion);
    verifyCheckout(previous, previousSha, previousVersion);
    temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "awb-release-candidate-")));

    const fresh = fixture(temp, "npx-setup");
    const npxAwb = (...args) => npm("npx", ["--no-install", "--", "awb", ...args], fresh);
    gate(1, () => {
      npm("npm", ["install", "--no-audit", "--no-fund", tarball], fresh);
      assert.equal(npxAwb("--version"), candidateVersion);
      fresh.env.AWB_SKILLS_CHECKOUT = candidate;
      console.log(npxAwb("setup", "--home", fresh.home, "--skills-cmd", skillsCommand));
    });

    gate(2, () => {
      const global = fixture(temp, "global-install");
      const awb = globalLauncher(global, path.join(temp, "global-prefix"));
      npm("npm", ["install", "--global", "--no-audit", "--no-fund", tarball], global);
      assert.equal(awb("--version"), candidateVersion);
    });

    gate(3, () => verifyManaged(fresh.home, npxAwb, candidate, candidateVersion));

    gate(4, () => {
      const { env } = fixture(temp, "packed-smoke");
      env.GITHUB_WORKSPACE = candidate;
      console.log(run(process.execPath, [".github/validate.mjs", "packed-smoke", tarball],
        { cwd: candidate, env }));
    });

    const upgrade = fixture(temp, "upgrade");
    const awb = globalLauncher(upgrade, path.join(temp, "upgrade-prefix"));
    const shared = path.join(upgrade.home, ".agents/AGENTS.md");
    gate(5, () => {
      npm("npm", ["install", "--global", "--no-audit", "--no-fund", "--registry", "https://registry.npmjs.org",
        "@onsager/awb@0.2.73"], upgrade);
      assert.equal(awb("--version"), previousVersion);
      upgrade.env.AWB_SKILLS_CHECKOUT = previous;
      console.log(awb("setup", "--home", upgrade.home, "--skills-cmd", skillsCommand));
      assert.equal(verifyManaged(upgrade.home, awb, previous, previousVersion).private_bytes, 0);
      fs.appendFileSync(shared, personal);

      npm("npm", ["install", "--global", "--no-audit", "--no-fund", tarball], upgrade);
      assert.equal(awb("--version"), candidateVersion);
      upgrade.env.AWB_SKILLS_CHECKOUT = candidate;
      console.log(awb("setup", "--home", upgrade.home, "--skills-cmd", skillsCommand));
      assert.equal(verifyManaged(upgrade.home, awb, candidate, candidateVersion).private_bytes, personal.length);
      assert.deepEqual(fs.readFileSync(shared).subarray(-personal.length), personal);
    });

    gate(6, () => {
      console.log(awb("uninstall", "--home", upgrade.home));
      verifyUninstalled(upgrade.home);
    });
    assert.equal(readDigest(), expectedDigest, "packed candidate changed during validation");
  } finally {
    if (temp) fs.rmSync(temp, { recursive: true, force: true });
    if (process.env.GITHUB_STEP_SUMMARY) {
      fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, [
        `## AWB ${candidateVersion} candidate proof (${process.env.RUNNER_OS})`,
        "",
        `Run ${process.env.GITHUB_RUN_ID}, artifact ${process.env.AWB_ARTIFACT_ID}`,
        `Candidate commit ${sha}, baseline commit ${previousSha}`,
        `Downloaded tarball SHA-256 ${digest ?? "unavailable"}`,
        "",
        "| Gate | Result |",
        "| --- | --- |",
        ...gates.map((label, index) => `| ${label} | ${results[index]} |`),
        "",
      ].join("\n"));
    }
  }
}

const { CANDIDATE_SHA: sha, PREVIOUS_SHA: previousSha } = process.env;
if (process.argv[2] === "pack") {
  verifyCheckout(candidate, sha, candidateVersion);
  run(process.execPath, [".github/validate.mjs", "pack", tarball], { cwd: candidate });
  const sha256 = readDigest();
  const evidence = { candidate: sha, version: candidateVersion, sha256 };
  fs.writeFileSync(metadata, JSON.stringify(evidence, null, 2) + "\n");
  fs.appendFileSync(process.env.GITHUB_OUTPUT, `sha256=${sha256}\n`);
  console.log(JSON.stringify(evidence));
} else {
  assert.equal(process.argv[2], "verify");
  prove(sha, previousSha);
}
