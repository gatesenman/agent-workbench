import assert from "node:assert/strict";
import { test } from "node:test";
import { evaluateDenyRules } from "./fixtures/deny-rules.mjs";

const send = "inbox.send";
const schedule = "schedule.write";
const routine = {
  id: "intake-routine-updates",
  action: send,
  reason: "Record routine updates in the activity log.",
  conditions: [
    { fact: "intakeEnabled", op: "eq", value: true },
    { fact: "messageKind", op: "in", value: ["status", "eta", "progress", "ack"] },
  ],
};
const queue = {
  id: "worker-needs-explicit-queue",
  action: send,
  reason: "Workers must explicitly queue sends to the Chief.",
  conditions: [
    { fact: "toChief", op: "eq", value: true },
    { fact: "senderRole", op: "eq", value: "worker" },
    { fact: "sendMode", op: "in", value: ["auto", "steer", "restart"] },
  ],
};
const workerSchedule = {
  id: "worker-schedule-write",
  action: schedule,
  reason: "Workers may only pause schedules.",
  conditions: [
    { fact: "senderRole", op: "eq", value: "worker" },
    { fact: "scheduleOperation", op: "in", value: ["create", "update"] },
  ],
};

function reverseRules(rules) {
  return rules.toReversed().map((rule) => ({
    ...rule,
    conditions: rule.conditions.toReversed().map((condition) => condition.op === "in"
      ? { ...condition, value: condition.value.toReversed() }
      : condition),
  }));
}

test("inbox and worker queue decisions are independent of rule, condition, and value order", () => {
  const rules = [routine, queue];
  const queuedRequest = {
    toChief: true, intakeEnabled: true, messageKind: "decision-request", senderRole: "worker", sendMode: "queue",
  };
  const cases = [
    [queuedRequest, []],
    [{ ...queuedRequest, sendMode: "auto" }, [queue]],
    [{ ...queuedRequest, messageKind: "progress" }, [routine]],
    [{ ...queuedRequest, messageKind: "progress", sendMode: "steer" }, [routine, queue]],
    [{ ...queuedRequest, messageKind: "progress", intakeEnabled: false }, []],
  ];
  for (const [facts, matchingRules] of cases) {
    const expected = matchingRules.length > 0
      ? { decision: "deny", matches: matchingRules.map(({ id, reason }) => ({ id, reason })) }
      : { decision: "allow" };
    const original = evaluateDenyRules(rules, send, facts);
    const reversed = evaluateDenyRules(reverseRules(rules), send, Object.fromEntries(Object.entries(facts).reverse()));
    assert.deepEqual(original, expected);
    assert.equal(reversed.decision, expected.decision);
    assert.deepEqual(new Set(reversed.matches), new Set(expected.matches));
  }
});

test("schedule fixtures deny worker creates and updates", () => {
  const rules = [routine, queue, workerSchedule];
  for (const scheduleOperation of ["create", "update", "pause"]) {
    const decision = evaluateDenyRules(rules, schedule, { senderRole: "worker", scheduleOperation });
    assert.equal(decision.decision, scheduleOperation === "pause" ? "allow" : "deny");
  }
  assert.deepEqual(evaluateDenyRules(rules, schedule, { senderRole: "manager", scheduleOperation: "create" }),
    { decision: "allow" });
});

test("unavailable facts only affect rules that can still match", () => {
  const workerSend = { toChief: true, senderRole: "worker", sendMode: "auto" };
  const cases = [
    [[], send, {}, { decision: "allow" }],
    [[routine], send, { intakeEnabled: true }, { decision: "unavailable" }],
    [[routine], send, { intakeEnabled: false }, { decision: "allow" }],
    [[routine], schedule, {}, { decision: "allow" }],
    [[routine, queue], send, workerSend, { decision: "deny", matches: [{ id: queue.id, reason: queue.reason }] }],
  ];
  for (const [rules, action, facts, expected] of cases) {
    assert.deepEqual(evaluateDenyRules(rules, action, facts), expected);
    assert.deepEqual(evaluateDenyRules(reverseRules(rules), action, facts), expected);
  }
});

test("invalid definitions and supplied facts are rejected", () => {
  const invalidRules = [
    [{ ...routine, id: "" }, /invalid deny rule/],
    [{ ...routine, action: " " }, /invalid deny rule/],
    [{ ...routine, reason: "" }, /invalid deny rule/],
    [{ ...routine, conditions: null }, /invalid deny rule/],
    [{ ...routine, conditions: [] }, /nonempty conditions array/],
    [{ ...routine, decide: "allow" }, /invalid deny rule/],
    [{ ...routine, conditions: [{ fact: "intakeEnabled", op: "eq" }] }, /invalid condition/],
    [{ ...routine, conditions: [{ fact: "messageKind", op: "regex", value: "status" }] }, /unknown condition operator/],
    [{ ...routine, conditions: [{ fact: "mode", op: "eq", value: "queue" }] }, /unknown condition fact/],
    [{ ...routine, conditions: [{ fact: "intakeEnabled", op: "eq", value: "true" }] }, /invalid condition value/],
    [{ ...routine, conditions: [{ fact: "messageKind", op: "in", value: "status" }] }, /invalid condition value/],
    [{ ...routine, conditions: [{ fact: "messageKind", op: "in", value: [] }] }, /invalid condition value/],
    [{ ...routine, conditions: [{ fact: "messageKind", op: "in", value: ["status", false] }] }, /invalid condition value/],
  ];
  const facts = { senderRole: "worker", scheduleOperation: "create" };
  for (const [rule, error] of invalidRules) {
    assert.throws(() => evaluateDenyRules([workerSchedule, rule], schedule, facts), error);
  }
  assert.throws(() => evaluateDenyRules([routine, { ...routine, action: schedule }], send), /duplicate rule ID/);
  assert.throws(() => evaluateDenyRules([routine], send, { kind: "status" }), /unknown fact/);
  assert.throws(() => evaluateDenyRules([routine], send, { intakeEnabled: "true" }), /invalid value for fact/);
  assert.throws(() => evaluateDenyRules([routine], send, { messageKind: undefined }), /invalid value for fact/);
});
