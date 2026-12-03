import { cpSync, existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import path from "node:path";
import { spawn } from "node:child_process";

const root = process.cwd();
const standalone = path.join(root, ".next/standalone");
const server = path.join(standalone, "server.js");
if (!existsSync(server)) throw new Error("Build first with npm run build.");
cpSync(path.join(root, ".next/static"), path.join(standalone, ".next/static"), { recursive: true });
cpSync(path.join(root, "public"), path.join(standalone, "public"), { recursive: true });
const args = process.argv.slice(2);
const option = (name, fallback) => args.includes(name) ? args[args.indexOf(name) + 1] : fallback;
const localEnv = existsSync(path.join(root, ".env.local")) ? parseEnv(readFileSync(path.join(root, ".env.local"), "utf8")) : {};
const child = spawn(process.execPath, [server], { stdio: "inherit", windowsHide: true, env: { ...localEnv, ...process.env, PORT: option("--port", process.env.PORT || "3000"), HOSTNAME: option("--hostname", "0.0.0.0") } });
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal));
child.on("exit", (code) => { process.exitCode = code || 0; });
