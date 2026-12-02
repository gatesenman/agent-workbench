import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, test } from "node:test";
import { loadRepositoryConfig, RepositoryConfigError } from "../skills/workbench-setup/scripts/repository-config.mjs";

const roots = [];
function repository() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "awb-config-"));
  roots.push(root);
  return root;
}
function write(root, relative, source) {
  const file = path.join(root, ...relative.split("/"));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, source);
  return file;
}
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function symlinkUnavailable(error) {
  return ["EPERM", "EACCES", "ENOTSUP", "EOPNOTSUPP", "ENOSYS"].includes(error.code);
}

test("discovers only the root entry and ignores nested and working-directory configs", () => {
  const root = repository();
  write(root, ".awb.yml", "name: root\n");
  write(root, "nested/.awb.yml", "name: nested\n");
  write(root, "nested/deep/file.yml", "extends: [nested/.awb.yml]\n");

  assert.deepEqual(loadRepositoryConfig(root), [{ file: ".awb.yml", config: { name: "root" } }]);
});

test("loads explicit root-relative parents once in parent-first order", () => {
  const root = repository();
  write(root, ".awb.yml", "extends:\n  - config/child.yml\n  - config/base.yml\nname: root\n");
  write(root, "config/child.yml", "extends: [config/base.yml]\nname: child\n");
  write(root, "config/base.yml", "name: base\n");

  assert.deepEqual(loadRepositoryConfig(root).map(({ file }) => file), ["config/base.yml", "config/child.yml", ".awb.yml"]);
});

test("reports inheritance cycles", () => {
  const root = repository();
  write(root, ".awb.yml", "extends: [a.yml]\n");
  write(root, "a.yml", "extends: [.awb.yml]\n");

  assert.throws(() => loadRepositoryConfig(root), (error) => error instanceof RepositoryConfigError && /\.awb\.yml:1: inheritance cycle/.test(error.message));
});

test("reports missing and nonfile parents", () => {
  const missing = repository();
  write(missing, ".awb.yml", "extends: [missing.yml]\n");
  assert.throws(() => loadRepositoryConfig(missing), /\.awb\.yml:1: extends file missing\.yml does not exist/);

  const nonfile = repository();
  write(nonfile, ".awb.yml", "extends: [folder.yml]\n");
  fs.mkdirSync(path.join(nonfile, "folder.yml"));
  assert.throws(() => loadRepositoryConfig(nonfile), /\.awb\.yml:1: extends file folder\.yml is not a regular file/);
});

test("rejects rooted, drive-relative, backslash, and parent traversal paths", () => {
  for (const parent of ["/outside.yml", "C:outside.yml", "C:/outside.yml", "..", "../outside.yml", "dir/../outside.yml", "dir\\outside.yml"]) {
    const root = repository();
    write(root, ".awb.yml", `extends: [${JSON.stringify(parent)}]\n`);
    assert.throws(() => loadRepositoryConfig(root), /\.awb\.yml:1: invalid extends path/);
  }
});

test("rejects a symlinked parent file", (t) => {
  const root = repository();
  const outside = write(root, "outside.yml", "name: outside\n");
  write(root, ".awb.yml", "extends: [alias.yml]\n");
  try {
    fs.symlinkSync(outside, path.join(root, "alias.yml"), process.platform === "win32" ? "file" : undefined);
  } catch (error) {
    if (symlinkUnavailable(error)) return t.skip(`symlink privilege unavailable: ${error.code}`);
    throw error;
  }
  assert.throws(() => loadRepositoryConfig(root), /\.awb\.yml:1: extends path alias\.yml traverses a symbolic link/);
});

test("rejects a symlinked directory component", (t) => {
  const root = repository();
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "awb-config-outside-"));
  roots.push(outside);
  write(outside, "parent.yml", "name: outside\n");
  write(root, ".awb.yml", "extends: [alias/parent.yml]\n");
  try {
    fs.symlinkSync(outside, path.join(root, "alias"), process.platform === "win32" ? "junction" : "dir");
  } catch (error) {
    if (symlinkUnavailable(error)) return t.skip(`symlink or junction privilege unavailable: ${error.code}`);
    throw error;
  }
  assert.throws(() => loadRepositoryConfig(root), /\.awb\.yml:1: extends path alias\/parent\.yml traverses a symbolic link/);
});

test("rejects a symlinked entry file", (t) => {
  const root = repository();
  const outsideRoot = fs.mkdtempSync(path.join(os.tmpdir(), "awb-config-outside-"));
  roots.push(outsideRoot);
  const outside = write(outsideRoot, "outside.yml", "name: outside\n");
  try {
    fs.symlinkSync(outside, path.join(root, ".awb.yml"), process.platform === "win32" ? "file" : undefined);
  } catch (error) {
    if (symlinkUnavailable(error)) return t.skip(`symlink privilege unavailable: ${error.code}`);
    throw error;
  }
  assert.throws(() => loadRepositoryConfig(root), /\.awb\.yml:1: extends path \.awb\.yml traverses a symbolic link/);
});

test("attributes malformed YAML and conversion failures to the file and a line", () => {
  const syntax = repository();
  write(syntax, ".awb.yml", "name: ok\nextends: [\n");
  assert.throws(() => loadRepositoryConfig(syntax), (error) => error instanceof RepositoryConfigError && /^\.awb\.yml:\d+:/.test(error.message));

  const conversion = repository();
  write(conversion, ".awb.yml", "name: ok\nextends: true\n");
  assert.throws(() => loadRepositoryConfig(conversion), (error) => error instanceof RepositoryConfigError && error.message === ".awb.yml:1: extends must be a list of paths");
});
