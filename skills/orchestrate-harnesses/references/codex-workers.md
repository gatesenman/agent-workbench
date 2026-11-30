# Codex Workers through the CLI

Run a Codex-harness role with:

~~~sh
timeout <s> codex exec -m <model> -c model_reasoning_effort=<effort> -s workspace-write
~~~

For Sol, pass `-c model_reasoning_effort=medium` for the shipped tier. The hook requires an explicit effort at or above the configured minimum.

For `codex exec`, put `-m <model>` or `--model=<model>` before the positional brief or heredoc. Use a literal model ID. For an off-ladder model, put the approval line in the brief.

For read-only review or research with Luna or Sol, select `-s read-only`. On Linux, Codex's kernel sandbox gives the Worker's shell processes read-only mounts and disables their network access. Give the Worker pre-fetched Git refs or paste the PR diff in the brief. Use `-c approval_policy=never` to keep shell execution inside the selected sandbox.

~~~sh
timeout 60 codex exec -m gpt-6-luna -s read-only -c approval_policy=never 'Review the diff between origin/main and HEAD.'

timeout 120 codex exec -m gpt-6.2-sol -s read-only -c approval_policy=never -c model_reasoning_effort=medium - <<'EOF'
Compare the error-handling paths in the supplied refs.
Return findings with file and line references.
EOF
~~~

Use a single-quoted positional brief or a terminal heredoc with a single-quoted delimiter and `-` as the prompt argument. The quoted delimiter keeps shell syntax in the brief literal. A verified invocation counts as delegation for Claude, Antigravity, and enrolled Codex Managers. It can include a literal leading `cd <dir> &&`, `timeout <duration>`, or `-C <dir>`. Shell expansions, additional commands, output redirects, and `-o <file>` fall outside that exemption.

For authorized write work, `-s workspace-write` accepts `-o <file>` to save the final message. Add `-c sandbox_workspace_write.network_access=true` only when the brief authorizes network work such as `git push` or `gh`. The hook denies `danger-full-access`. If the sandbox cannot start, report the gap.

Launch as a tracked background command so exit signals completion. Verify the process and final message before reporting a Worker as running or finished. Honor the configured tier weekly brake. Fresh usage at or above it blocks that tier; 100 means block once the weekly allowance is used. Use [Magpie quota guidance](magpie.md) when installed; unknown or stale readings need an explicit bounded Manager exception. Never read credentials to obtain usage.

Apply `policy.max_auto_rework` across tiers after the initial attempt. At the limit, follow [design and stuck checkpoints](manager.md#design-and-stuck-checkpoints). Never silently reset the count or run endless cheap retries. These are Manager decisions, not checks enforced by a controller.
