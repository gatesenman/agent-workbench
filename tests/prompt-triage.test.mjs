import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { launcherName, runLauncher, windows } from "./fixtures/executables.mjs";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const CHIEF = "example-chief-thread";
const SENDER = "example-same-thread";
const LINKED_SENDER = "example-linked-thread";
const LINKED_ENV = "example-linked-environment";
const FOOTER_SOURCE = "example-footer-source";
const MESSAGE_ID = FOOTER_SOURCE.slice(-8) + ":7";
const SAME = `[T3 Code: the agent in T3 thread "${SENDER}" sent this message, not the user.]`;
const LINKED = `[T3 Code: the agent in T3 thread "${LINKED_SENDER}" on linked environment "${LINKED_ENV}" sent this message, not the user.]`;
const TOOLS = "[T3 Code: this message came through T3 Code's tools, not from the user typing in this chat.]";
const PRIVATE = ["ExampleInternalName", "https://example.test/secret", "git show 1234", "private-test-token", "/private/attachment.pdf"];
const STATUS = "Status update: " + PRIVATE.join(" ");
const footer = (kind = "status") =>
  `-- WB_MSG from=example-footer-env/${FOOTER_SOURCE} kind=${kind} sent=2026-11-25T05:40Z id=${MESSAGE_ID} re=none`;
const prompt = (start = SAME, body = STATUS, end = footer()) => `${start}\n\n${body}\n\n${end}`;
const guard = (reason) => `awb triage: keep (guard: ${reason})`;

function fixture(t) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "awb-triage-")));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const skills = path.join(home, ".agents", "skills");
  for (const name of ["orchestrate-harnesses", "workbench-setup"]) {
    fs.cpSync(path.join(ROOT, "skills", name), path.join(skills, name), { recursive: true });
  }
  const env = {
    ...process.env, HOME: home, USERPROFILE: home, T3CODE_THREAD_ID: CHIEF, AGENT_WORKBENCH_STATE_HOME: "",
    XDG_STATE_HOME: "", XDG_CONFIG_HOME: "", CODEX_HOME: "", CLAUDE_CONFIG_DIR: "",
    PATH: path.dirname(process.execPath) + path.delimiter + process.env.PATH,
  };
  const config = path.join(home, ".config", "agent-workbench");
  fs.mkdirSync(config, { recursive: true });
  const state = path.join(home, ".local", "state", "agent-workbench");
  const installer = path.join(skills, "workbench-setup", "scripts", "workbench.mjs");
  function install(enabled) {
    fs.writeFileSync(path.join(config, "workers.yml"), JSON.stringify({
      policy: { prompt_triage: enabled, chief_pm: { environment: "example-local-environment", thread: CHIEF } },
    }));
    const result = spawnSync(process.execPath, [installer, "install"], { cwd: home, env, encoding: "utf8" });
    assert.equal(result.status, 0, result.stdout + result.stderr);
  }
  async function submit(input, runtime = {}, event = {}) {
    const settings = JSON.parse(fs.readFileSync(path.join(home, ".claude", "settings.json"), "utf8"));
    const { command, args } = settings.hooks.UserPromptSubmit[0].hooks[0];
    const child = args
      ? spawn(command, args, { env: { ...env, ...runtime }, cwd: home })
      : spawn("/bin/sh", ["-c", command], { env: { ...env, ...runtime }, cwd: home });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    child.stdin.end(JSON.stringify({ hook_event_name: "UserPromptSubmit", session_id: "example-session", prompt: input, ...event }));
    const [status] = await once(child, "close");
    assert.equal(status, 0, stderr);
    assert.equal(stderr, "");
    if (!stdout) return null;
    const result = JSON.parse(stdout);
    const context = result.hookSpecificOutput?.additionalContext;
    assert.equal(typeof context, "string");
    assert.doesNotMatch(context, /[\r\n]/);
    assert.deepEqual(result, { hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: context } });
    return context;
  }
  return { home, env, state, install, submit, config: path.join(config, "decide.json"),
    audit: path.join(state, "prompt-triage") };
}

test("the installed Claude advisory guards scope and sends only closed-vocabulary descriptions", async (t) => {
  const f = fixture(t);
  f.install(undefined);
  assert.equal(await f.submit(prompt()), null);
  assert.equal(fs.existsSync(f.audit), false);
  f.install(true);
  assert.equal(await f.submit(prompt(), { T3CODE_THREAD_ID: "other-thread" }), null);
  assert.equal(await f.submit(prompt(), { T3CODE_THREAD_ID: "" }), null);
  assert.equal(await f.submit(prompt(), { T3CODE_THREAD_ID: CHIEF + " " }), null);
  assert.equal(await f.submit(prompt(), {}, { agent_id: "example-agent" }), null);
  assert.equal(fs.existsSync(f.audit), false);

  const requests = [];
  let answer = { probability: 0.8, model: "jev-1.14.0" };
  const server = createServer(async (req, res) => {
    let text = "";
    for await (const chunk of req) text += chunk;
    requests.push(text);
    if (answer.timeout) return;
    if (answer.httpError) { res.writeHead(503).end(); return; }
    const criteria = JSON.parse(text).questions.decision.criteria;
    const drop = Object.keys(criteria).find((key) => criteria[key] === "drop");
    const keep = Object.keys(criteria).find((key) => criteria[key] === "keep");
    const probability = answer.probability;
    res.end(JSON.stringify({ model: answer.model, usage: { input_tokens: 1, output_tokens: 1 }, answers: { decision: {
      type: "choice", choice: probability >= 0.5 ? drop : keep, confidence: Math.max(probability, 1 - probability),
      probabilities: answer.noProbabilities ? undefined : { [drop]: probability, [keep]: 1 - probability },
    } } }));
  });
  t.after(() => { server.closeAllConnections(); server.close(); });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const config = { endpoint: `http://127.0.0.1:${server.address().port}/systemone`, model: "typesafe/jev-latest", api_key: "fixture-key" };
  const configure = (value) => fs.writeFileSync(f.config, typeof value === "string" ? value : JSON.stringify(value), { mode: 0o600 });
  configure(config);

  const reset = path.join(f.state, "manager-turns", "example-session.json");
  const staleTurn = JSON.parse(fs.readFileSync(reset, "utf8")).turn;
  assert.equal(await f.submit(prompt()), "awb triage: drop-candidate p=0.8 model=jev-1.14.0");
  const resetState = JSON.parse(fs.readFileSync(reset, "utf8"));
  assert.equal(resetState.count, 0);
  assert.notEqual(resetState.turn, staleTurn);
  answer = { probability: 0.799, model: "jev-1.14.0" };
  assert.equal(await f.submit(prompt(LINKED, "Acknowledged.", footer("decision").replace(/ sent=\S+/, ""))),
    "awb triage: keep p=0.799 model=jev-1.14.0");
  answer = { probability: 0.91, model: "jev-1.15.0" };
  assert.equal(await f.submit(prompt(TOOLS).replaceAll("\n", "\r\n")), "awb triage: drop-candidate p=0.91 model=jev-1.15.0");

  for (const input of [prompt("Owner"), " " + prompt(), prompt(SAME.replace("not the user", "from the user")),
    prompt().replace("]\n\n", "]\n")]) {
    assert.equal(await f.submit(input), guard("owner/no-preamble"));
  }
  for (const end of ["", footer() + "\nextra", footer() + "\n" + footer(), footer() + " id=duplicat:1", footer() + " extra=field",
    footer() + " ", footer().replace("11-25", "02-31"), footer().replace(MESSAGE_ID, "bogus-id:1")]) {
    assert.equal(await f.submit(prompt(SAME, STATUS, end)), guard("no-valid-footer"));
  }
  for (const kind of ["decision-request", "blocked", "review-request", "alert", "result"]) {
    assert.equal(await f.submit(prompt(TOOLS, "Noted.", footer(kind))), guard("protected-kind"));
  }
  assert.equal(await f.submit(prompt(SAME, "Noted.", footer("request"))), guard("ineligible-kind"));
  assert.equal(await f.submit(prompt(SAME, PRIVATE.join(" "))), guard("no-safe-description"));
  assert.equal(requests.length, 3);

  configure("{ malformed");
  assert.equal(await f.submit(prompt()), guard("decision-config"));
  configure({ ...config, model: "another-model" });
  assert.equal(await f.submit(prompt()), guard("decision-config"));
  assert.equal(requests.length, 3);
  configure(config);
  for (const result of [
    { model: "", reason: "missing-resolved-model" },
    { model: "jev-1.15.0\nInjected line", reason: "missing-resolved-model" },
    { model: "typesafe/jev-latest", reason: "missing-resolved-model" },
    { model: undefined, reason: "decision-error" },
    { noProbabilities: true, reason: "decision-error" },
    { httpError: true, reason: "decision-error" },
    { timeout: true, reason: "decision-timeout" },
  ]) {
    answer = { model: "jev-1.15.0", probability: 0.95, ...result };
    assert.equal(await f.submit(prompt()), guard(result.reason));
  }

  const audit = fs.readdirSync(f.audit).sort().map((filename) => {
    const file = path.join(f.audit, filename);
    if (!windows) assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    return fs.readFileSync(file, "utf8");
  }).join("");
  const rows = audit.trim().split("\n").map(JSON.parse);
  assert.deepEqual(rows.slice(0, 3).map(({ message_id, sender_thread_id, probability, model }) =>
    [message_id, sender_thread_id, probability, model]), [
    [MESSAGE_ID, SENDER, 0.8, "jev-1.14.0"],
    [MESSAGE_ID, LINKED_SENDER, 0.799, "jev-1.14.0"],
    [MESSAGE_ID, null, 0.91, "jev-1.15.0"],
  ]);
  for (const row of rows) {
    assert.deepEqual(Object.keys(row).sort(), ["action", "latency_ms", "message_id", "model", "probability", "reason", "sender_thread_id", "time"]);
    assert.ok(Number.isInteger(row.latency_ms) && row.latency_ms >= 0);
    assert.ok(Number.isFinite(Date.parse(row.time)));
  }
  assert.deepEqual(rows.find(({ reason }) => reason === "owner/no-preamble").message_id, MESSAGE_ID);
  assert.deepEqual(rows.find(({ reason }) => reason === "no-valid-footer").message_id, null);
  assert.doesNotMatch(audit, /example-footer-source|example-linked-environment|private-test-token|Injected line/);

  const log = path.join(f.audit, new Date().toISOString().slice(0, 10) + ".jsonl");
  const saved = fs.existsSync(log);
  if (saved) fs.renameSync(log, log + ".saved");
  fs.mkdirSync(log);
  answer = { model: "jev-1.15.0", probability: 0.95 };
  assert.equal(await f.submit(prompt()), guard("audit-write"));
  fs.rmdirSync(log);
  if (saved) fs.renameSync(log + ".saved", log);

  for (const [index, text] of requests.entries()) {
    for (const secret of [...PRIVATE, MESSAGE_ID, SENDER, LINKED_SENDER, LINKED_ENV, FOOTER_SOURCE, CHIEF]) {
      assert.ok(!text.includes(secret), `request ${index} exposed a private field`);
    }
    const body = JSON.parse(text);
    const decision = body.questions.decision;
    const question = "Should the recipient keep this message for attention or consider dropping it as routine noise? Keep it if the description leaves any doubt.";
    assert.deepEqual(body, { model: "typesafe/jev-latest", state: {
      state: index === 1 ? "A standalone acknowledgment."
        : "A message marked as status that opens with a routine status heading. Further detail is unavailable.",
      question,
    }, questions: { decision: { type: "choice", instructions: question, criteria: decision.criteria } } });
    assert.deepEqual(Object.values(decision.criteria).sort(), ["drop", "keep"]);
    assert.ok(Object.keys(decision.criteria).every((id) => /^[a-f\d-]{36}$/.test(id)));
  }

  const earlier = (days) => new Date(Date.now() - days * 86_400_000).toISOString();
  for (const days of [1, 7]) {
    const time = earlier(days);
    const sender = days === 1 ? SENDER : "example-expired-thread";
    fs.appendFileSync(path.join(f.audit, time.slice(0, 10) + ".jsonl"),
      JSON.stringify({ ...rows[0], sender_thread_id: sender, time }) + "\n", { mode: 0o600 });
  }
  const installed = path.join(f.home, ".local", "bin", launcherName("agent-workbench"));
  const report = runLauncher(installed, ["triage", "report"], { encoding: "utf8", env: f.env });
  assert.equal(report.status, 0, report.stderr);
  const today = earlier(0).slice(0, 10);
  const todayRows = rows.filter(({ time }) => time.startsWith(today));
  assert.ok(report.stdout.includes(`${today} UTC · ${todayRows.filter(({ action }) => action === "drop-candidate").length} drop candidates · ${todayRows.filter(({ model }) => model).length} scored`));
  assert.match(report.stdout, /Resolved model jev-1\.15\.0 \(changed from jev-1\.14\.0\)/);
  assert.match(report.stdout, /  2  example-same-thread\r?\n  1  unknown/);
  assert.doesNotMatch(report.stdout, /example-expired-thread|example-footer-source/);
});
