import fs from "node:fs";
import path from "node:path";
import { parseDocument } from "../vendor/yaml/index.js";

export class RepositoryConfigError extends Error {
  constructor(file, line, message) {
    super(`${file}:${line}: ${message}`);
    this.name = "RepositoryConfigError";
    this.file = file;
    this.line = line;
  }
}

const ENTRY = ".awb.yml";
const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

function lineAt(source, offset) {
  return source.slice(0, Math.max(0, offset)).split("\n").length;
}

function errorLine(error, document, source) {
  const position = error?.linePos?.[0]?.line;
  if (Number.isInteger(position) && position > 0) return position;
  const offset = error?.pos?.[0];
  if (Number.isInteger(offset) && offset >= 0) return lineAt(source, offset);
  const start = document?.range?.[0];
  return Number.isInteger(start) && start >= 0 ? lineAt(source, start) : 1;
}

function validateParentPath(value, file, line) {
  if (typeof value !== "string" || value.length === 0 || value.startsWith("/") || value.includes("\\") || value.includes(":")) {
    throw new RepositoryConfigError(file, line, `invalid extends path ${JSON.stringify(value)}; use a relative slash-separated path`);
  }
  const parts = value.split("/");
  if (parts.some((part) => part === "" || part === "." || part === ".." || /[. ]$/.test(part) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i.test(part))) {
    throw new RepositoryConfigError(file, line, `invalid extends path ${JSON.stringify(value)}; path segments must stay within the repository`);
  }
  return parts.join("/");
}

function regularFileWithoutSymlinks(root, relative, diagnosticFile, line) {
  const parts = relative.split("/");
  let current = root;
  for (let index = 0; index < parts.length; index += 1) {
    current = path.join(current, parts[index]);
    let stat;
    try {
      stat = fs.lstatSync(current);
    } catch (error) {
      if (error.code === "ENOENT" || error.code === "ENOTDIR") {
        throw new RepositoryConfigError(diagnosticFile, line, `extends file ${relative} does not exist`);
      }
      throw error;
    }
    if (stat.isSymbolicLink()) throw new RepositoryConfigError(diagnosticFile, line, `extends path ${relative} traverses a symbolic link`);
    if (index < parts.length - 1 && !stat.isDirectory()) {
      throw new RepositoryConfigError(diagnosticFile, line, `extends path ${relative} has a non-directory component`);
    }
    if (index === parts.length - 1 && !stat.isFile()) {
      throw new RepositoryConfigError(diagnosticFile, line, `extends file ${relative} is not a regular file`);
    }
  }
  return current;
}

function parseConfig(source, file) {
  const document = parseDocument(source);
  if (document.errors.length) {
    const error = document.errors[0];
    throw new RepositoryConfigError(file, errorLine(error, document, source), error.message);
  }
  let value;
  try {
    value = document.toJS();
  } catch (error) {
    throw new RepositoryConfigError(file, errorLine(error, document, source), `could not convert YAML: ${error.message}`);
  }
  if (!isRecord(value)) throw new RepositoryConfigError(file, 1, "configuration must be a mapping");
  const extendsValue = Object.hasOwn(value, "extends") ? value.extends : [];
  if (!Array.isArray(extendsValue) || extendsValue.some((parent) => typeof parent !== "string")) {
    throw new RepositoryConfigError(file, 1, "extends must be a list of paths");
  }
  return { value, extends: extendsValue };
}

/** Read the repository-root .awb.yml and its explicitly listed root-relative parents. */
export function loadRepositoryConfig(repositoryRoot) {
  if (typeof repositoryRoot !== "string" || repositoryRoot.length === 0) throw new TypeError("repositoryRoot must be an explicit path");
  const root = path.resolve(repositoryRoot);
  if (!fs.statSync(root).isDirectory()) throw new TypeError("repositoryRoot must be a directory");

  const ordered = [];
  const loaded = new Map();
  const active = new Set();

  function visit(relative, fromFile = ENTRY, fromLine = 1) {
    if (active.has(relative)) throw new RepositoryConfigError(fromFile, fromLine, `inheritance cycle through ${relative}`);
    if (loaded.has(relative)) return;
    active.add(relative);
    const fullPath = regularFileWithoutSymlinks(root, relative, fromFile, fromLine);
    const source = fs.readFileSync(fullPath, "utf8");
    const parsed = parseConfig(source, relative);
    for (const rawParent of parsed.extends) {
      const parent = validateParentPath(rawParent, relative, 1);
      visit(parent, relative, 1);
    }
    active.delete(relative);
    loaded.set(relative, parsed.value);
    ordered.push({ file: relative, config: parsed.value });
  }

  visit(ENTRY);
  return ordered;
}
