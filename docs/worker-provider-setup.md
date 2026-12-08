# Worker provider setup

Choose a preset matching the coding tool and account you already use. The presets configure Worker routing; Claude Code or Codex still runs the agents. T3 is optional: both tools can use their native local subagents without it. T3-only capabilities, including cross-provider tiers, are optional.

## Choose a preset

- [Claude Pro or Max](examples/workers/claude-pro-max.yml) uses Claude Code's native Claude Worker tiers.
- [ChatGPT Plus or Pro with Codex](examples/workers/chatgpt-codex.yml) uses Codex CLI's native Worker tiers.
- [DeepSeek API with Claude Code](examples/workers/deepseek-claude-code.yml) routes Claude Code Workers to DeepSeek's Anthropic-compatible API. This requires a DeepSeek API account and API key; a ChatGPT or Claude subscription does not include DeepSeek API usage.

Copy the chosen preset to the personal override at `~/.agents/skills/example-workbench/workers.yml`, or to the machine-specific override at `~/.config/agent-workbench/workers.yml` (when `XDG_CONFIG_HOME` is set to an absolute path, use `$XDG_CONFIG_HOME/agent-workbench/workers.yml`). The machine-specific override takes precedence over the personal one. These paths are read by AWB; `awb install` does not copy a preset there for you.

```sh
mkdir -p ~/.agents/skills/example-workbench
cp docs/examples/workers/claude-pro-max.yml ~/.agents/skills/example-workbench/workers.yml
```

Replace the source filename with the preset you selected. Then install or refresh the resolved Worker configuration and inspect what AWB sees:

```sh
awb install
awb workers
```

`awb workers` shows the effective configuration and selected profile. It does not contact a model provider.

## Sign in to the coding tool

- **Claude Pro/Max:** Install Claude Code, start `claude`, and sign in with the Claude account that has the Pro or Max plan. Choose the Claude preset above.
- **ChatGPT Plus/Pro:** Install Codex CLI, run `codex`, and sign in with the ChatGPT account that has Plus or Pro. Choose the Codex preset above.
- **DeepSeek API:** Create an API key in the [DeepSeek platform](https://platform.deepseek.com/), then configure Claude Code to use DeepSeek's [Anthropic-compatible API](https://api-docs.deepseek.com/guides/anthropic_api). Set `ANTHROPIC_BASE_URL` to `https://api.deepseek.com/anthropic` and `ANTHROPIC_AUTH_TOKEN` to the key in the environment that launches Claude Code. Keep the key in a local secret store or shell environment; never put it in the preset or commit it. Choose the DeepSeek preset above.

The DeepSeek preset supplies model routing names; the endpoint and credential are configured separately in Claude Code's environment. Confirm the current model names and account requirements in DeepSeek's documentation before use. T3 can optionally route work across providers; native local Claude Code and Codex subagents do not require T3.

These instructions describe configuration only. No authenticated provider calls or live Worker delegations were tested.
