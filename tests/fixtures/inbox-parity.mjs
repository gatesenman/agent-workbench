import { evaluateAction } from "../../skills/workbench-setup/scripts/rules-test.mjs";

const action = "inbox.send";
const chiefKinds = ["decision-request", "blocked", "alert", "result"];
const routineKinds = ["status", "eta", "progress", "ack"];
const kinds = [...chiefKinds, ...routineKinds];
const modesRequiringQueue = ["auto", "steer", "restart"];
const eq = (fact, value) => ({ fact, op: "eq", value });
const oneOf = (fact, value) => ({ fact, op: "in", value });
const deny = (id, ...conditions) => ({ id, action, decide: "deny", conditions });

const workerMode = [eq("senderRole", "worker"), oneOf("sendMode", modesRequiringQueue)];
const managerToChief = [eq("senderRole", "manager"), eq("toChief", true)];
const rules = [
  deny("worker-chief-mode", eq("toChief", true), ...workerMode),
  deny("worker-intake-mode", eq("intakeEnabled", true), ...workerMode),
  deny("routine-intake", eq("intakeEnabled", true), oneOf("messageKind", routineKinds)),
  deny("legacy-chief-kind", ...managerToChief, eq("intakeEnabled", false), oneOf("messageKind", ["eta", "progress", "ack", "other"])),
  deny("queue-chief-kind", ...managerToChief, eq("intakeEnabled", true), eq("messageKind", "other")),
];

export function evaluateInboxFixture({ input, chief, intake, localEnvironment, role, kind }) {
  const environment = input.environmentId?.trim() || localEnvironment;
  const matches = (address) => input.threadId.trim() === address.thread && environment === address.environment;
  const toChief = matches(chief);
  // This fact describes the addressed call. An enabled setting does not put peers in intake.
  const intakeEnabled = Boolean(intake?.coordinator && (toChief || matches(intake.coordinator)));
  const result = evaluateAction({ rules }, action, {
    toChief,
    intakeEnabled,
    senderRole: role,
    messageKind: kinds.includes(kind) ? kind : "other",
    sendMode: input.mode ?? "auto",
  });
  return { denied: result.rule?.decide === "deny", intakeEnabled };
}

export function inboxParityCases(chief, coordinator) {
  const reference = `${chief.thread.slice(-8)}:42`;
  const eta = "2028-02-29T08:00Z";
  const enabled = { coordinator };
  const fixtures = [
    { name: "legacy absent preserves omitted mode and local environment", intake: undefined, kind: "alert", target: { thread: chief.thread }, mode: undefined },
    { name: "legacy false admits a correlated ETA", intake: false, kind: "status", reference, eta },
    { name: "legacy false needs an ETA for correlated status", intake: false, kind: "status", reference, denial: "admission", metadataGap: true },
    { name: "legacy false leaves coordinator traffic alone", intake: false, kind: "status", target: coordinator },
    { name: "legacy worker needs an explicit queue", intake: undefined, kind: "alert", role: "worker", mode: undefined, denial: "mode" },
    { name: "Chief admits a decision request with omitted mode", kind: "decision-request", mode: undefined, forwardMode: "queue" },
    { name: "Chief admits a blocker", kind: "blocked", forwardMode: "queue" },
    { name: "Chief admits an alert", kind: "alert", forwardMode: "queue" },
    { name: "Chief needs a final footer", kind: "alert", afterFooter: "\nMore body.", denial: "admission", metadataGap: true },
    { name: "Chief admits a correlated result", kind: "result", reference, forwardMode: "queue" },
    { name: "Chief needs a result reference", kind: "result", denial: "admission", metadataGap: true },
    { name: "Chief needs its own result reference", kind: "result", reference: "peer:42", denial: "admission", metadataGap: true },
    { name: "Chief denies a missing footer", denial: "admission" },
    { name: "Chief denies another footer kind", kind: "request", denial: "admission" },
    { name: "coordinator queues an unfooted send", target: coordinator, forwardMode: "queue" },
    { name: "intake denies correlated status with ETA", kind: "status", reference, eta, denial: "routine" },
    { name: "intake denies ETA kind", kind: "eta", target: coordinator, denial: "routine" },
    { name: "intake denies progress", kind: "progress", denial: "routine" },
    { name: "intake denies acknowledgment", kind: "ack", target: coordinator, denial: "routine" },
    { name: "Chief thread in another environment keeps its mode", kind: "status", target: { ...chief, environment: "another-env" } },
    { name: "coordinator thread in another environment keeps its mode", kind: "status", target: { ...coordinator, environment: "another-env" } },
    { name: "worker cannot omit mode for the Chief", kind: "alert", role: "worker", mode: undefined, denial: "mode" },
    { name: "worker cannot steer the coordinator", kind: "alert", role: "worker", target: coordinator, denial: "mode" },
    { name: "worker may queue an unfooted send to the Chief", role: "worker", mode: "queue" },
  ];
  return fixtures.map((fixture) => {
    const { target = chief, kind, reference, eta, afterFooter = "" } = fixture;
    const mode = Object.hasOwn(fixture, "mode") ? fixture.mode : "steer";
    const footer = kind ? `\n\n-- WB_MSG kind=${kind}${reference ? ` re=${reference}` : ""}${eta ? ` eta=${eta}` : ""}` : "";
    return {
      ...fixture,
      role: fixture.role ?? "manager",
      intake: Object.hasOwn(fixture, "intake") ? fixture.intake : enabled,
      input: {
        threadId: target.thread,
        ...(target.environment !== undefined && { environmentId: target.environment }),
        ...(mode !== undefined && { mode }),
        message: `Fixture message.${footer}${afterFooter}`,
      },
    };
  });
}
