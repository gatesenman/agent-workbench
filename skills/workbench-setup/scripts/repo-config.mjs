import fs from "node:fs";
import path from "node:path";
import { parseDocument } from "../vendor/yaml/index.js";

const isMapping = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const inside = (root, target) => {
  const relative = path.relative(root, target);
  return relative === "" || (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(`..${path.sep}`));
};
const sourceName = (root, file) => path.relative(root, file).split(path.sep).join("/");

function repositoryRoot(directory) {
  let current = fs.realpathSync(directory);
  while (true) {
    const marker = path.join(current, ".git");
    try {
      fs.statSync(marker);
      return current;
    } catch (error) {
      if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error;
    }
    const parent = path.dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

function parseRepositoryDocument(text, source) {
  const document = parseDocument(text, { version: "1.2" });
  if (document.errors.length) throw new Error(`${source}: invalid YAML: ${document.errors[0].message}`);
  const value = document.toJS();
  if (!isMapping(value)) throw new Error(`${source}: document must be a mapping`);
  for (const key of Object.keys(value)) {
    if (!["version", "extends", "rules"].includes(key)) throw new Error(`${source}: unsupported field ${key}`);
  }
  if (Object.hasOwn(value, "version") && (!Number.isInteger(value.version) || value.version < 1)) {
    throw new Error(`${source}: version must be a positive integer`);
  }
  if (Object.hasOwn(value, "extends") && !(typeof value.extends === "string" || (Array.isArray(value.extends) && value.extends.every((parent) => typeof parent === "string")))) {
    throw new Error(`${source}: extends must be a path or a list of paths`);
  }
  return value;
}

/** Load the nearest repository .awb.yml and its parents, oldest parent first. */
export function loadRepositoryConfig(workingDirectory = process.cwd()) {
  const start = fs.realpathSync(workingDirectory);
  const root = repositoryRoot(start);
  if (!root) return null;

  let current = start;
  let entry = null;
  while (inside(root, current)) {
    const candidate = path.join(current, ".awb.yml");
    try {
      if (fs.statSync(candidate).isFile()) {
        entry = candidate;
        break;
      }
    } catch (error) {
      if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error;
    }
    if (current === root) break;
    current = path.dirname(current);
  }
  if (!entry) return { root, sources: [] };

  const sources = [];
  const visited = new Set();
  const active = new Set();
  const visit = (file) => {
    const lexical = path.resolve(file);
    if (!inside(root, lexical)) throw new Error(`configuration path escapes repository: ${file}`);
    let real;
    try {
      real = fs.realpathSync(lexical);
    } catch (error) {
      if (error.code === "ENOENT" || error.code === "ENOTDIR") throw new Error(`configuration parent not found: ${sourceName(root, lexical)}`);
      throw error;
    }
    if (!inside(root, real)) throw new Error(`configuration path escapes repository: ${sourceName(root, lexical)}`);
    if (!fs.statSync(real).isFile()) throw new Error(`configuration parent is not a file: ${sourceName(root, real)}`);
    if (active.has(real)) throw new Error(`configuration inheritance cycle at ${sourceName(root, real)}`);
    if (visited.has(real)) return;

    active.add(real);
    const source = sourceName(root, real);
    const value = parseRepositoryDocument(fs.readFileSync(real, "utf8"), source);
    const parents = value.extends === undefined ? [] : Array.isArray(value.extends) ? value.extends : [value.extends];
    for (const parent of parents) visit(path.resolve(path.dirname(real), parent));
    active.delete(real);
    visited.add(real);
    sources.push({ source, value });
  };
  visit(entry);
  return { root, sources };
}
