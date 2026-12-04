import { existsSync, renameSync } from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

// Build without dotenv files; Sites injects
// credentials at runtime. Never copy production credentials into the bundle.
const root = process.cwd();
const moved = [];
const childEnv = { ...process.env };
for (const key of ["ZHIHU_ACCESS_SECRET", "ZHIHU_ACCESS_SECRET_SECONDARY", "SIM_SIGNING_SECRET", "LLM_BASE_URL", "LLM_API_KEY", "LLM_MODEL"]) delete childEnv[key];
function run(relative, args) {
  const result = spawnSync(process.execPath, [path.join(root, relative), ...args], { cwd: root, env: childEnv, stdio: "inherit", windowsHide: true });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`Build command failed: ${relative} (${result.status})`);
}
try {
  for (const name of [".env", ".env.local", ".env.production", ".env.production.local"]) {
    const original = path.resolve(root, name);
    const backup = path.resolve(root, `${name}.build-secret-backup`);
    if (path.dirname(original) !== root || path.dirname(backup) !== root) throw new Error("Unexpected env path.");
    if (existsSync(backup)) throw new Error(`Restore ${name}.build-secret-backup before building.`);
    if (existsSync(original)) { renameSync(original, backup); moved.push({ original, backup }); }
  }
  run("scripts/build.mjs", []);
} finally {
  for (const { original, backup } of moved.reverse()) renameSync(backup, original);
}
// Run the scanner after restoring dotenv, so it can compare every configured
// secret against the raw assets and final deployable bundle.
run("scripts/package-worker.mjs", []);
