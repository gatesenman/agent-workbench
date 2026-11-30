const PROGRAM = /^[a-z]+$/;
const POSITIVE_INTEGER = /^0*[1-9][0-9]*$/;
const SIMPLE_FLAGS = new Map([
  ["cat", []],
  ["head", ["-n"]],
  ["ls", ["-a", "-l"]],
  ["tail", ["-n"]],
  ["wc", ["-l", "-w", "-c"]],
]);
const GREP_FLAGS = ["-F", "-i", "-n", "-m", "-e"];
const GREP_NUMERIC_FLAGS = new Set(["-m"]);
const GIT_FLAGS = new Map([
  ["diff", ["--no-ext-diff", "--no-textconv", "--stat", "--numstat", "--name-only", "--name-status",
    "--cached", "--staged", "--check", "--no-color", "-U"]],
  ["log", ["--no-ext-diff", "--no-textconv", "--oneline", "--stat", "--name-only", "--name-status",
    "--no-merges", "--first-parent", "--no-color", "-n", "--max-count"]],
  ["show", ["--no-ext-diff", "--no-textconv", "--stat", "--numstat", "--name-only", "--name-status",
    "--no-patch", "-s", "--no-color"]],
  ["status", ["--short", "-s", "--porcelain", "--branch", "-b", "--no-color"]],
  ["rev-parse", ["--abbrev-ref", "--short", "--verify", "--show-toplevel", "--is-inside-work-tree",
    "--git-common-dir", "--symbolic-full-name"]],
  ["ls-files", ["--cached", "--others", "--exclude-standard", "--modified", "--deleted", "--unmerged", "--stage"]],
]);
const NUMERIC_FLAGS = new Set(["-n", "-m", "-U", "--max-count"]);

export function parseLiteralArgv(command) {
  if (typeof command !== "string" || /[\x00-\x08\x0a-\x1f\x7f]/.test(command)) return null;

  const words = /'([^'\x00-\x1f\x7f]*)'|[A-Za-z0-9_./,:@%+=-]+/y;
  const separators = /[ \t]*/y;
  const argv = [];
  let offset = 0;
  while (offset < command.length) {
    separators.lastIndex = offset;
    separators.exec(command);
    if (separators.lastIndex === command.length) break;
    if (argv.length && separators.lastIndex === offset) return null;
    words.lastIndex = separators.lastIndex;
    const word = words.exec(command);
    if (!word || (!argv.length && !PROGRAM.test(word[0]))) return null;
    argv.push(word[1] ?? word[0]);
    offset = words.lastIndex;
  }
  return argv.length ? argv : null;
}

function readOptions(args, flags, numericFlags, unique = false) {
  const seen = new Set();
  let index = 0;
  while (args[index]?.startsWith("-") && args[index] !== "--") {
    const flag = args[index++];
    if (!flags.includes(flag) || (unique && seen.has(flag))) return null;
    seen.add(flag);
    if (numericFlags.has(flag) && !POSITIVE_INTEGER.test(args[index++] ?? "")) return null;
    if (flag === "-e" && !args[index++]) return null;
  }
  return { seen, operands: args.slice(index) };
}

function hasFileOperands(args, minimum) {
  if (args[0] === "--") return args.length - 1 >= minimum;
  return args.length >= minimum && args.every((arg) => !arg.startsWith("-"));
}

function allowedGit(args) {
  const [pager, subcommand, ...rest] = args;
  const flags = GIT_FLAGS.get(subcommand);
  if (pager !== "--no-pager" || !flags) return false;

  const parsed = readOptions(rest, flags, NUMERIC_FLAGS);
  if (!parsed) return false;
  const { seen, operands } = parsed;
  const separator = operands.indexOf("--");
  const refs = separator < 0 ? operands : operands.slice(0, separator);
  if (refs.some((arg) => arg.startsWith("-"))) return false;

  switch (subcommand) {
    case "diff":
    case "log":
      return seen.has("--no-ext-diff");
    case "show":
      return seen.has("--no-ext-diff") && refs.length > 0 && refs.every(Boolean);
    case "status":
    case "ls-files":
      return refs.length === 0;
    case "rev-parse":
      return separator < 0 && rest.length > 0;
  }
}

export function isAllowedReadOnlyWorkerShell(command) {
  const argv = parseLiteralArgv(command);
  if (!argv) return false;
  const [program, ...args] = argv;
  if (program === "pwd") return args.length === 0;
  if (program === "git") return allowedGit(args);
  if (program === "grep") {
    const parsed = readOptions(args, GREP_FLAGS, GREP_NUMERIC_FLAGS, true);
    return !!parsed && parsed.seen.has("-e") && hasFileOperands(parsed.operands, 1);
  }
  const flags = SIMPLE_FLAGS.get(program);
  if (!flags) return false;
  const parsed = readOptions(args, flags, NUMERIC_FLAGS, true);
  return !!parsed && hasFileOperands(parsed.operands, program === "ls" ? 0 : 1);
}
