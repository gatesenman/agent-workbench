import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { loadRepositoryConfig } from "../skills/workbench-setup/scripts/repo-config.mjs";

const temporary = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "awb-repo-config-")));
after(() => fs.rmSync(temporary, { recursive: true, force: true }));
const repo = (name) => {
  const root = path.join(temporary, name);
  fs.mkdirSync(root, { recursive: true });
  fs.mkdirSync(path.join(root, ".git"));
  return root;
};
const write = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};

test("returns no sources without a config and stops discovery at the repository root", () => {
  const outer = repo("boundary");
  const root = path.join(outer, "worktree");
  fs.mkdirSync(path.join(root, ".git"), { recursive: true });
  write(path.join(outer, ".awb.yml"), "version: 1\nrules: {}\n");
  fs.mkdirSync(path.join(root, "nested"));
  assert.deepEqual(loadRepositoryConfig(path.join(root, "nested")), { root, sources: [] });
});

test("discovers the nearest config and resolves parents before children with stable origins", () => {
  const root = repo("inheritance");
  write(path.join(root, "base.yml"), "version: 1\nrules: {base: {mode: ask}}\n");
  write(path.join(root, "shared.yml"), "version: 1\nextends: base.yml\nrules: {shared: {mode: deny}}\n");
  write(path.join(root, ".awb.yml"), "version: 1\nextends: [base.yml, shared.yml]\nrules: {local: {mode: ask}}\n");
  write(path.join(root, "nested", ".awb.yml"), "version: 1\nrules: {nested: {mode: deny}}\n");
  const config = loadRepositoryConfig(path.join(root, "nested"));
  assert.deepEqual(config.sources.map(({ source }) => source), ["nested/.awb.yml"]);
  const inherited = loadRepositoryConfig(root);
  assert.deepEqual(inherited.sources.map(({ source }) => source), ["base.yml", "shared.yml", ".awb.yml"]);
  assert.deepEqual(inherited.sources.map(({ value }) => Object.keys(value.rules)), [["base"], ["shared"], ["local"]]);
});

test("rejects cycles, missing parents, malformed YAML, and unsupported fields", () => {
  const root = repo("invalid");
  write(path.join(root, ".awb.yml"), "version: 1\nextends: child.yml\n");
  write(path.join(root, "child.yml"), "version: 1\nextends: .awb.yml\n");
  assert.throws(() => loadRepositoryConfig(root), /inheritance cycle/);
  write(path.join(root, ".awb.yml"), "version: 1\nextends: absent.yml\n");
  assert.throws(() => loadRepositoryConfig(root), /parent not found/);
  write(path.join(root, "invalid.yml"), "- not a mapping\n");
  write(path.join(root, ".awb.yml"), "version: 1\nextends: invalid.yml\n");
  assert.throws(() => loadRepositoryConfig(root), /document must be a mapping/);
  fs.mkdirSync(path.join(root, "directory-parent"));
  write(path.join(root, ".awb.yml"), "version: 1\nextends: directory-parent\n");
  assert.throws(() => loadRepositoryConfig(root), /parent is not a file/);
  write(path.join(root, ".awb.yml"), "version: [broken\n");
  assert.throws(() => loadRepositoryConfig(root), /invalid YAML/);
  write(path.join(root, ".awb.yml"), "version: 1\npermissions: {}\n");
  assert.throws(() => loadRepositoryConfig(root), /unsupported field permissions/);
});

test("rejects lexical and symlink paths outside the repository", (context) => {
  const root = repo("escape");
  const outside = path.join(temporary, "outside.yml");
  write(outside, "version: 1\nrules: {}\n");
  write(path.join(root, ".awb.yml"), "version: 1\nextends: ../outside.yml\n");
  assert.throws(() => loadRepositoryConfig(root), /escapes repository/);

  const externalDirectory = path.join(temporary, "external");
  fs.mkdirSync(externalDirectory);
  write(path.join(externalDirectory, "base.yml"), "version: 1\nrules: {}\n");
  const link = path.join(root, "linked");
  try {
    fs.symlinkSync(externalDirectory, link, process.platform === "win32" ? "junction" : "dir");
  } catch (error) {
    if (process.platform === "win32" && ["EPERM", "EACCES"].includes(error.code)) {
      context.skip("Windows directory junction creation is unavailable");
      return;
    }
    throw error;
  }
  write(path.join(root, ".awb.yml"), "version: 1\nextends: linked/base.yml\n");
  assert.throws(() => loadRepositoryConfig(root), /escapes repository/);
});

test("uses authoritative Git markers and validates an existing entry", () => {
  const fake = path.join(temporary, "fake-git");
  fs.mkdirSync(path.join(fake, ".git"), { recursive: true });
  assert.throws(() => loadRepositoryConfig(fake), /invalid Git repository marker/);
  const root = repo("entry-check");
  fs.mkdirSync(path.join(root, ".awb.yml"));
  assert.throws(() => loadRepositoryConfig(root), /entry is not a file/);
  fs.rmSync(path.join(root, ".awb.yml"), { recursive: true });
  try { fs.symlinkSync(path.join(root, "missing.yml"), path.join(root, ".awb.yml")); }
  catch (error) { if (["EPERM", "EACCES"].includes(error.code)) return; throw error; }
  assert.throws(() => loadRepositoryConfig(root), /parent not found/);
});

test("rejects blank, rooted, and tagged input with source context", () => {
  const root = repo("yaml-boundaries");
  for (const parent of ["''", "'/absolute.yml'", "'C:relative.yml'"]) {
    write(path.join(root, ".awb.yml"), `extends: ${parent}\n`);
    assert.throws(() => loadRepositoryConfig(root), /\.awb\.yml: extends entries/);
  }
  write(path.join(root, ".awb.yml"), "!custom {version: 1}\n");
  assert.throws(() => loadRepositoryConfig(root), /\.awb\.yml: document must be a plain mapping/);
});

test("resolves inherited paths from the declaring file", () => {
  const root = repo("declaring-relative");
  write(path.join(root, "nested", "child.yml"), "extends: base.yml\n");
  write(path.join(root, "nested", "base.yml"), "rules: {nested: true}\n");
  write(path.join(root, ".awb.yml"), "extends: nested/child.yml\n");
  assert.deepEqual(loadRepositoryConfig(root).sources.map(({ source }) => source), ["nested/base.yml", "nested/child.yml", ".awb.yml"]);
});
