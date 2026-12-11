import { lstatSync, realpathSync } from "node:fs";
import path from "node:path";

function isInside(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative === "" || (
    relative !== ".."
    && !relative.startsWith(`..${path.sep}`)
    && !path.isAbsolute(relative)
  );
}

/** Resolve existing or new CI report paths without following links outside the repository. */
export function workspaceFile(value, fallback) {
  const root = realpathSync(process.cwd());
  const candidate = path.resolve(root, value || fallback);
  if (!isInside(root, candidate) || candidate === root) {
    throw new Error(`CI report path must name a file inside the repository: ${value || fallback}`);
  }

  const parent = realpathSync(path.dirname(candidate));
  if (!isInside(root, parent)) {
    throw new Error(`CI report parent must stay inside the repository: ${value || fallback}`);
  }

  try {
    const existing = realpathSync(candidate);
    if (!isInside(root, existing)) {
      throw new Error(`CI report path must not follow a link outside the repository: ${value || fallback}`);
    }
    return existing;
  } catch (error) {
    if (!error || error.code !== "ENOENT") throw error;
    try {
      if (lstatSync(candidate).isSymbolicLink()) {
        throw new Error(`CI report path must not be a dangling symlink: ${value || fallback}`);
      }
    } catch (statError) {
      if (!statError || statError.code !== "ENOENT") throw statError;
    }
  }

  const resolved = path.join(parent, path.basename(candidate));
  if (!isInside(root, resolved)) {
    throw new Error(`CI report path must stay inside the repository: ${value || fallback}`);
  }
  return resolved;
}
