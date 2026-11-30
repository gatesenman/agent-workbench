import assert from "node:assert/strict";
import test from "node:test";
import { isAllowedReadOnlyWorkerShell as allowed, parseLiteralArgv } from "../skills/orchestrate-harnesses/scripts/read-only-shell.mjs";

test("parseLiteralArgv splits horizontal whitespace and preserves single-quoted data", () => {
  assert.deepEqual(parseLiteralArgv("\t cat   --\t'file with spaces' one/file-1.md\t"), [
    "cat", "--", "file with spaces", "one/file-1.md",
  ]);
  assert.deepEqual(parseLiteralArgv("git --no-pager show --no-ext-diff origin/main:path/to/file"), [
    "git", "--no-pager", "show", "--no-ext-diff", "origin/main:path/to/file",
  ]);
  assert.deepEqual(parseLiteralArgv("grep -e 'a[0-9] # b | $(literal)' notes.md"), [
    "grep", "-e", "a[0-9] # b | $(literal)", "notes.md",
  ]);
  assert.deepEqual(parseLiteralArgv("cat ''"), ["cat", ""]);
});

test("parseLiteralArgv rejects nonliteral syntax and adjacent words", () => {
  for (const command of [
    null, 42, "", " \t ", "/usr/bin/cat f", "/usr/bin/git status", "./cat f", "'cat' f", "CAT f",
    "FOO=1 cat f", "cat café", "cat 'file", "cat 'a'b", "cat a'b'", "cat 'a''b'", 'cat "a"',
    "cat foo\\ bar", "cat $FILE", "cat $(pwd)", "cat `pwd`", "cat *", "cat a?b", "cat [a-z]",
    "cat {a,b}", "cat ~/file", "cat file # comment", "cat f > out", "cat < f", "cat f; pwd",
    "cat f && pwd", "cat f || pwd", "cat f | head", "cat f &", "(cat f)", "cat f\npwd",
    "cat f\r", "cat f\x00", "cat f\x1b", "cat f\x7f", "cat 'a\tb'", "cat 'a\nb'",
    "cat\u00a0f",
  ]) assert.equal(parseLiteralArgv(command), null, JSON.stringify(command));
});

test("allows each local program with its exact options and operands", () => {
  for (const command of [
    "cat a b", "cat -- -dash", "grep -e x f", "grep -F -i -n -m 2 -e 'two words' -- -file f",
    "grep -e '-pattern' f", "head f", "head -n 1 -- -file", "ls", "ls -a -l .", "ls -- -dir",
    "pwd", "tail f", "tail -n 2 f", "wc -l -w -c f", "wc -- -file",
  ]) assert.equal(allowed(command), true, command);
});

test("rejects unlisted programs, clustered flags, and malformed local arguments", () => {
  for (const command of [
    "/usr/bin/cat f", "/usr/bin/git --no-pager status", "env cat f", "command cat f",
    "FOO=1 cat f", "gh api repos/o/r", "gh pr view 1", "rg x f", "python3 script.py",
    "cat", "cat --", "cat -file", "cat f -n", "cat f -- -file",
    "grep x f", "grep -e x", "grep -e '' f", "grep -F -e x --", "grep -e x -e y f",
    "grep -m 0 -e x f", "grep -m 1.5 -e x f", "grep -m -e x f", "grep -e x f -i",
    "grep -Fni -e x f", "grep -ex f", "grep -r -e x f", "grep -e x -file",
    "head -n10 f", "head -n 0 f", "head -n +2 f", "head -n -1 f", "head -n", "head -n 2",
    "head f -n 2", "ls -la", "ls -d .", "ls . -a", "pwd --", "pwd .",
    "tail -f f", "tail -n f", "tail --", "wc -l -l f", "wc -w", "wc -l -file",
    "wc --files0-from=f",
  ]) assert.equal(allowed(command), false, command);
});

test("allows the exact Git read subcommands, flags, and separators", () => {
  for (const args of [
    "diff --no-ext-diff",
    "diff --no-ext-diff --no-textconv --stat --numstat --name-only --name-status --cached --staged --check --no-color -U 3 HEAD -- -path",
    "log --no-ext-diff --no-textconv --oneline --stat --name-only --name-status --no-merges --first-parent --no-color -n 2 --max-count 3 HEAD",
    "show --no-ext-diff --no-textconv --stat --numstat --name-only --name-status --no-patch -s --no-color HEAD -- -path",
    "show --no-ext-diff origin/main:path/to/file",
    "status", "status --short -s --porcelain --branch -b --no-color -- -path",
    "rev-parse --abbrev-ref --short --verify --show-toplevel --is-inside-work-tree --git-common-dir --symbolic-full-name HEAD",
    "rev-parse HEAD", "rev-parse --show-toplevel",
    "ls-files", "ls-files --cached --others --exclude-standard --modified --deleted --unmerged --stage -- -path",
  ]) assert.equal(allowed(`git --no-pager ${args}`), true, args);
});

test("rejects Git global flags, aliases, enabling helpers, output flags, and malformed arguments", () => {
  for (const command of [
    "git diff --no-ext-diff", "git --no-pager", "git --no-pager st", "git --no-pager checkout HEAD",
    "git --no-pager -c alias.st=status st", "git -C . --no-pager status", "git --git-dir=.git --no-pager status",
    "git --work-tree=. --no-pager status", "git --exec-path=bin --no-pager status",
    "git --paginate --no-pager log --no-ext-diff", "git -p status", "git -P status",
    "git --bare --no-pager status", "git --config-env=core.pager=PAGER --no-pager status",
  ]) assert.equal(allowed(command), false, command);

  for (const subcommand of ["diff", "log", "show"]) {
    for (const args of ["HEAD", "HEAD --no-ext-diff", "-- --no-ext-diff HEAD",
      "--no-ext-diff --output out HEAD", "--no-ext-diff --output=out HEAD",
      "--no-ext-diff --ext-diff HEAD", "--no-ext-diff --textconv HEAD"]) {
      const command = `git --no-pager ${subcommand} ${args}`;
      assert.equal(allowed(command), false, command);
    }
  }
  for (const args of [
    "diff --no-ext-diff -U5", "diff --no-ext-diff -U 0", "diff --no-ext-diff HEAD --stat",
    "log --no-ext-diff -n10", "log --no-ext-diff --max-count=3", "log --no-ext-diff -n -2",
    "log --no-ext-diff --max-count", "show --no-ext-diff", "show --no-ext-diff -- HEAD", "show --no-ext-diff ''",
    "status -sb", "status --porcelain=v2", "status path", "ls-files path", "ls-files --debug",
    "rev-parse", "rev-parse -- --verify", "rev-parse --parseopt", "rev-parse HEAD --short",
  ]) assert.equal(allowed(`git --no-pager ${args}`), false, args);
});
