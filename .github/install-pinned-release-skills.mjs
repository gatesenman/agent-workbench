import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { pathToFileURL } from "node:url";

// AWB passes its default source and native installer flags through --skills-cmd.
const [action, source, ...flags] = process.argv.slice(2);
assert.equal(action, "add");
assert.equal(source, "onsager-ai/agent-workbench");
const checkout = process.env.AWB_SKILLS_CHECKOUT;
assert.ok(path.isAbsolute(checkout), "AWB_SKILLS_CHECKOUT must point to a pinned local checkout");
const cli = pathToFileURL(path.join(checkout, "skills/workbench-setup/scripts/cli.mjs"));
const { NATIVE_SKILLS, npmInvocation } = await import(cli.href);
const [command, args] = npmInvocation("npx", ["--yes", NATIVE_SKILLS, action, checkout, ...flags]);
console.log(JSON.stringify([command, ...args]));
const result = spawnSync(command, args, { stdio: "inherit" });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
