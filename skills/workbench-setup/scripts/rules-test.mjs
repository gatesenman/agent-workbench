import { decisionRank, resolveRepositoryPolicy } from "./policy-resolver.mjs";

export const rulesTestHelp = `Usage: awb rules test --action <name> --fixture demo --repo <path>

Evaluate one exact action against the trusted in-memory demo user layer and the
optional .awb.yml at the supplied repository root. This is a dry run only.

Options:
  --action <name>   One exact harness-neutral action name
  --fixture demo    Use the built-in trusted demonstration user layer
  --repo <path>     Repository root containing the optional .awb.yml`;

const userLayer = Object.freeze({
  rules: Object.freeze([Object.freeze({
    id: "demo-worker-dispatch",
    action: "worker.dispatch",
    decide: "ask",
    origin: Object.freeze({ file: "built-in demo user layer", line: 1, column: 1 }),
  })]),
  policy: Object.freeze({ origin: Object.freeze({ file: "built-in demo user layer", line: 1, column: 1 }) }),
});

// This vocabulary is for trusted callers supplying normalized facts in code.
const factValues = new Map([
  ["toChief", new Set([true, false])],
  ["intakeEnabled", new Set([true, false])],
  ["messageKind", new Set(["decision-request", "blocked", "alert", "result", "status", "eta", "progress", "ack", "other"])],
  ["senderRole", new Set(["manager", "worker"])],
  ["sendMode", new Set(["auto", "queue", "steer", "restart"])],
  ["scheduleOperation", new Set(["create", "update", "pause"])],
]);

function isRecord(value) {
  return value !== null && typeof value === "object" &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value));
}

function matchesConditions(rule, action, facts) {
  if (rule.conditions === undefined) return rule.action === action;
  if (!Array.isArray(rule.conditions)) throw new TypeError(`rule ${rule.id} conditions must be an array`);

  let matches = rule.action === action;
  for (const condition of rule.conditions) {
    if (!isRecord(condition) || Reflect.ownKeys(condition).length !== 3 ||
        !["fact", "op", "value"].every((key) => Object.hasOwn(condition, key))) {
      throw new TypeError(`invalid condition in rule ${rule.id}`);
    }
    const { fact, op, value } = condition;
    if (op !== "eq" && op !== "in") throw new TypeError(`unknown condition operator in rule ${rule.id}`);
    const allowed = factValues.get(fact);
    if (!allowed) throw new TypeError(`unknown condition fact in rule ${rule.id}`);
    const choices = op === "eq" ? [value] : value;
    if (!Array.isArray(choices) || choices.length === 0 ||
        [...choices].some((choice) => !allowed.has(choice))) {
      throw new TypeError(`invalid condition value for ${fact} in rule ${rule.id}`);
    }
    if (rule.action !== action) continue;
    if (!Object.hasOwn(facts, fact)) throw new TypeError(`missing fact ${fact} for action ${action}`);
    if (!choices.includes(facts[fact])) matches = false;
  }
  return matches;
}

/** Evaluate all matching exact-action rules from a resolved user policy without enforcement. */
export function evaluateAction(resolvedPolicy, action, facts = {}) {
  if (typeof action !== "string" || action.length === 0) throw new TypeError("action must be a nonempty string");
  if (!isRecord(facts)) throw new TypeError("facts must be a record");
  for (const fact of Reflect.ownKeys(facts)) {
    const allowed = factValues.get(fact);
    if (!allowed) throw new TypeError(`unknown fact ${String(fact)}`);
    if (!allowed.has(facts[fact])) throw new TypeError(`invalid value for fact ${fact}`);
  }

  let winner;
  let winningRank = -1;
  for (const rule of resolvedPolicy.rules) {
    const rank = decisionRank(rule.decide);
    if (!matchesConditions(rule, action, facts)) continue;
    // A stable ID resolves equal decisions for the single-rule diagnostic.
    if (rank > winningRank || (rank === winningRank && rule.id < winner.id)) {
      winner = rule;
      winningRank = rank;
    }
  }
  return winner ? { matched: true, action, rule: winner } : { matched: false, action };
}

/** Resolve the built-in exact-action demo layer and evaluate it for a repository. */
export function evaluateActionAtRepository(repositoryRoot, action) {
  const resolvedPolicy = resolveRepositoryPolicy(repositoryRoot, userLayer);
  return evaluateAction(resolvedPolicy, action);
}

export function runRulesTest(args) {
  if (args.length === 1 && ["--help", "-h"].includes(args[0])) {
    console.log(rulesTestHelp);
    return 0;
  }
  try {
    const options = new Map();
    for (let index = 0; index < args.length; index += 1) {
      const flag = args[index];
      if (!["--action", "--fixture", "--repo"].includes(flag)) throw new Error(`unknown option ${flag}`);
      if (options.has(flag)) throw new Error(`${flag} may be supplied only once`);
      if (!args[index + 1] || args[index + 1].startsWith("--")) throw new Error(`${flag} requires a value`);
      options.set(flag, args[++index]);
    }
    const action = options.get("--action");
    if (!action) throw new Error("--action is required");
    if (options.get("--fixture") !== "demo") throw new Error("--fixture demo is required");
    const repositoryRoot = options.get("--repo");
    if (!repositoryRoot) throw new Error("--repo is required");

    const result = evaluateActionAtRepository(repositoryRoot, action);
    if (!result.matched) {
      console.log(`Unmatched action: ${JSON.stringify(action)} (no rule in fixture '${options.get("--fixture")}')`);
      return 0;
    }
    const { rule } = result;
    const origin = (value) => `${value.file}${value.line ? `:${value.line}:${value.column}` : ""}`;
    console.log(`Action: ${action}`);
    console.log(`Decision: ${rule.decide}`);
    console.log(`Rule: ${rule.id}`);
    console.log(`Rationale: ${rule.reason}`);
    console.log(`Origin: ${origin(rule.origin)}`);
    if (rule.shadowed) console.log(`Shadowed: ${rule.shadowed.decide} from ${origin(rule.shadowed.origin)}`);
    console.log("Dry run only: this result does not authorize or enforce an action.");
    return 0;
  } catch (error) {
    console.error(`awb rules test: ${error.message}\n\n${rulesTestHelp}`);
    return 2;
  }
}
