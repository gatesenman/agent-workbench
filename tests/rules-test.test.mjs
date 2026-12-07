import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { resolveRepositoryPolicy } from "../skills/workbench-setup/scripts/policy-resolver.mjs";
import { evaluateAction } from "../skills/workbench-setup/scripts/rules-test.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cli = path.join(root, "bin", "awb.mjs");

function repository(t, config) {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "awb-rules-test-")));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  if (config !== undefined) fs.writeFileSync(path.join(directory, ".awb.yml"), config);
  const home = path.join(directory, "home");
  fs.cpSync(path.join(root, "skills", "workbench-setup"), path.join(home, ".agents", "skills", "workbench-setup"), { recursive: true });
  return { directory, home };
}

function run({ directory, home }, action = "worker.dispatch") {
  return spawnSync(process.execPath, [cli, "--home", home, "rules", "test", "--action", action, "--fixture", "demo", "--repo", directory], { encoding: "utf8" });
}

test("the CLI reports the original demo decision without facts", (t) => {
  const result = run(repository(t));
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.stdout.trimEnd().split(/\r?\n/), [
    "Action: worker.dispatch",
    "Decision: ask",
    "Rule: demo-worker-dispatch",
    "Rationale: user layer",
    "Origin: built-in demo user layer:1:1",
    "Dry run only: this result does not authorize or enforce an action.",
  ]);
});

test("the CLI reports a tightened decision and both origins", (t) => {
  const repo = repository(t, "version: 1\nrules:\n  - id: demo-worker-dispatch\n    decide: deny\n");
  const result = run(repo);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Decision: deny/);
  assert.match(result.stdout, /Rationale: repository policy tightens ask to deny/);
  assert.ok(result.stdout.includes(`Origin: ${path.join(repo.directory, ".awb.yml")}:4:13`), result.stdout);
  assert.match(result.stdout, /Shadowed: ask from built-in demo user layer:1:1/);
  assert.match(result.stdout, /does not authorize or enforce/);
});

test("the CLI reports an unmatched exact action", (t) => {
  const result = run(repository(t), "worker.dispatch.extra");
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Unmatched action: "worker\.dispatch\.extra"/);
});

test("invalid and loosening repository rules fail through the CLI", (t) => {
  const invalid = run(repository(t, "version: 1\nrules:\n  - id: not-in-demo\n    decide: deny\n"));
  assert.equal(invalid.status, 2);
  assert.match(invalid.stderr, /unknown rule id not-in-demo/);

  const loosening = run(repository(t, "version: 1\nrules:\n  - id: demo-worker-dispatch\n    decide: allow\n"));
  assert.equal(loosening.status, 2);
  assert.match(loosening.stderr, /loosens user decision ask/);
});

const send = "inbox.send";
const schedule = "schedule.write";
const inboxRules = [
  {
    id: "chief-requests",
    action: send,
    decide: "allow",
    conditions: [
      { fact: "toChief", op: "eq", value: true },
      { fact: "messageKind", op: "in", value: ["decision-request", "blocked", "alert"] },
    ],
  },
  {
    id: "intake-routine-updates",
    action: send,
    decide: "deny",
    conditions: [
      { fact: "intakeEnabled", op: "eq", value: true },
      { fact: "messageKind", op: "in", value: ["status", "eta", "progress", "ack"] },
    ],
  },
  {
    id: "worker-needs-explicit-queue",
    action: send,
    decide: "deny",
    conditions: [
      { fact: "senderRole", op: "eq", value: "worker" },
      { fact: "sendMode", op: "in", value: ["auto", "steer", "restart"] },
    ],
  },
  {
    id: "review-send",
    action: send,
    decide: "ask",
    conditions: [{ fact: "senderRole", op: "eq", value: "worker" }],
  },
];
const scheduleRules = [
  {
    id: "review-schedule-write",
    action: schedule,
    decide: "ask",
    conditions: [{ fact: "scheduleOperation", op: "in", value: ["create", "update"] }],
  },
  {
    id: "pause-allowed",
    action: schedule,
    decide: "allow",
    conditions: [{ fact: "scheduleOperation", op: "eq", value: "pause" }],
  },
  {
    id: "worker-schedule-write",
    action: schedule,
    decide: "deny",
    conditions: [
      { fact: "senderRole", op: "eq", value: "worker" },
      { fact: "scheduleOperation", op: "in", value: ["create", "update"] },
    ],
  },
];

test("normalized inbox and Worker queue facts give the same decision in any order", () => {
  const reordered = inboxRules.map((rule) => ({
    ...rule,
    conditions: rule.conditions?.toReversed().map((condition) => condition.op === "in"
      ? { ...condition, value: condition.value.toReversed() }
      : condition),
  })).toReversed();
  const queuedRequest = {
    toChief: true, intakeEnabled: true, messageKind: "decision-request", senderRole: "worker", sendMode: "queue",
  };
  const cases = [
    [{ ...queuedRequest, senderRole: "manager" }, "allow", "chief-requests"],
    [queuedRequest, "ask", "review-send"],
    [{ ...queuedRequest, sendMode: "auto" }, "deny", "worker-needs-explicit-queue"],
    [{ ...queuedRequest, messageKind: "progress" }, "deny", "intake-routine-updates"],
    [{ ...queuedRequest, messageKind: "progress", sendMode: "steer" }, "deny", "intake-routine-updates"],
    [{ ...queuedRequest, messageKind: "progress", intakeEnabled: false }, "ask", "review-send"],
  ];
  for (const [facts, decide, id] of cases) {
    const original = evaluateAction({ rules: inboxRules }, send, facts);
    const equivalentFacts = Object.fromEntries(Object.entries(facts).reverse());
    const equivalent = evaluateAction({ rules: reordered }, send, equivalentFacts);
    assert.equal(original.rule.decide, decide);
    assert.equal(original.rule.id, id);
    assert.equal(equivalent.rule.decide, decide);
    assert.equal(equivalent.rule.id, id);
  }
});

test("native schedule operation facts distinguish a pause from creating or updating", () => {
  const rules = [...inboxRules, ...scheduleRules];
  const cases = [
    ["worker", "pause", "allow"],
    ["worker", "create", "deny"],
    ["worker", "update", "deny"],
    ["manager", "create", "ask"],
  ];
  for (const [senderRole, scheduleOperation, decide] of cases) {
    const expected = evaluateAction({ rules }, schedule, { senderRole, scheduleOperation });
    const equivalent = evaluateAction({ rules: rules.toReversed() }, schedule, { scheduleOperation, senderRole });
    assert.equal(expected.rule.decide, decide);
    assert.deepEqual(equivalent, expected);
  }
});

test("trusted action evaluation rejects unknown or invalid conditions, facts, and decisions", () => {
  const rule = scheduleRules[1];
  const cases = [
    [{ ...rule, conditions: null }, {}, /conditions must be an array/],
    [{ ...rule, conditions: [{ fact: "scheduleOperation", op: "regex", value: "pause" }] }, {}, /unknown condition operator/],
    [{ ...rule, conditions: [{ fact: "operation", op: "eq", value: "pause" }] }, {}, /unknown condition fact/],
    [{ ...rule, conditions: [{ fact: "scheduleOperation", op: "in", value: ["pause", false] }] }, {}, /invalid condition value/],
    [{ ...rule, conditions: [{ fact: "scheduleOperation", op: "eq", value: { startsWith: "p" } }] }, {}, /invalid condition value/],
    [rule, { operation: "pause" }, /unknown fact/],
    [rule, { scheduleOperation: "delete" }, /invalid value for fact/],
    [rule, { toChief: "true" }, /invalid value for fact/],
    [rule, {}, /missing fact scheduleOperation/],
    [{ ...rule, decide: "permit" }, { scheduleOperation: "pause" }, /unsupported decision/],
  ];
  for (const [candidate, facts, error] of cases) {
    assert.throws(() => evaluateAction({ rules: [candidate] }, schedule, facts), error);
  }
  const invalidElsewhere = { ...rule, conditions: [{ fact: "unknown", op: "eq", value: true }] };
  assert.throws(() => evaluateAction({ rules: [invalidElsewhere] }, send), /unknown condition fact/);
});

test("a repository can tighten a trusted conditional rule without changing its match", (t) => {
  const repo = repository(t, "version: 1\nrules:\n  - id: pause-allowed\n    decide: deny\n");
  const origin = { file: "internal fixture" };
  const userLayer = { rules: [{ ...scheduleRules[1], origin }], policy: { origin } };
  const policy = resolveRepositoryPolicy(repo.directory, userLayer);

  const pause = evaluateAction(policy, schedule, { scheduleOperation: "pause" });
  assert.equal(pause.rule.decide, "deny");
  assert.equal(pause.rule.origin.file, path.join(repo.directory, ".awb.yml"));
  assert.deepEqual(pause.rule.shadowed, { decide: "allow", origin });
  assert.deepEqual(evaluateAction(policy, schedule, { scheduleOperation: "update" }), { matched: false, action: schedule });

  fs.writeFileSync(path.join(repo.directory, ".awb.yml"), "version: 1\nrules:\n  - id: pause-allowed\n    decide: deny\n    conditions: []\n");
  assert.throws(() => resolveRepositoryPolicy(repo.directory, userLayer), /unknown rule key conditions/);
});
