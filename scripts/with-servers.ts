/**
 * Runs a command against a local Worker and app, then stops both. CI uses it
 * for the realtime and API checks:
 *
 *   npx tsx scripts/with-servers.ts npm run test:realtime
 *
 * Steps: create the tables in the local database file (TURSO_DATABASE_URL),
 * start `wrangler dev` with JWT_SECRET passed in and its state in a temporary
 * folder, start the built app (`next start`), wait for both health routes,
 * run the command, stop everything. Build the app first (`npm run build`)
 * with the same NEXT_PUBLIC_PARTYKIT_HOST, because the Worker's address is
 * fixed into the build.
 *
 * Where things listen comes from the variables the checks already read:
 * NEXT_PUBLIC_PARTYKIT_HOST (default 127.0.0.1:8787) and APP_URL (default
 * http://127.0.0.1:3000). INSPECTOR_PORT (default 9229) is wrangler's
 * debugger port. SKIP_APP=1 starts only the Worker.
 *
 * The checks sign up throwaway users, so only a local file database is
 * accepted.
 */
import "dotenv/config";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const command = process.argv.slice(2);
if (command.length === 0) {
  console.error("usage: tsx scripts/with-servers.ts <command> [args...]");
  process.exit(2);
}

const secret = process.env.JWT_SECRET;
const dbUrl = process.env.TURSO_DATABASE_URL;
if (!secret || !dbUrl) {
  console.error("JWT_SECRET and TURSO_DATABASE_URL are required.");
  process.exit(2);
}
if (!dbUrl.startsWith("file:")) {
  console.error("TURSO_DATABASE_URL must be a local file (file:...): the checks sign up test users.");
  process.exit(2);
}

const partyHost = process.env.NEXT_PUBLIC_PARTYKIT_HOST || "127.0.0.1:8787";
const [partyIp, partyPort = "8787"] = partyHost.split(":");
const appUrl = new URL(process.env.APP_URL || "http://127.0.0.1:3000");
const inspectorPort = process.env.INSPECTOR_PORT || "9229";
const skipApp = process.env.SKIP_APP === "1";

const work = mkdtempSync(join(tmpdir(), "privatechat-servers-"));
const children: { name: string; proc: ChildProcess; log: string }[] = [];

function start(name: string, cmd: string, args: string[]) {
  const log = join(work, `${name}.log`);
  const fd = openSync(log, "a");
  // Its own process group, so stopping it also stops what it started
  // (wrangler runs workerd, next runs its server).
  const proc = spawn(cmd, args, {
    detached: true,
    stdio: ["ignore", fd, fd],
    env: { ...process.env, NEXT_PUBLIC_PARTYKIT_HOST: partyHost },
  });
  children.push({ name, proc, log });
}

function signalGroup(proc: ChildProcess, signal: NodeJS.Signals) {
  if (proc.pid === undefined || proc.exitCode !== null) return;
  try {
    process.kill(-proc.pid, signal);
  } catch {
    /* already gone */
  }
}

async function stopAll() {
  for (const { proc } of children) signalGroup(proc, "SIGTERM");
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline && children.some((c) => c.proc.exitCode === null && c.proc.signalCode === null)) {
    await new Promise((r) => setTimeout(r, 100));
  }
  for (const { proc } of children) signalGroup(proc, "SIGKILL");
}

function showLogs() {
  for (const { name, log } of children) {
    const lines = readFileSync(log, "utf8").trimEnd().split("\n").slice(-60);
    console.error(`\n--- last lines of the ${name} log ---\n${lines.join("\n")}`);
  }
}

async function waitFor(url: string, timeoutMs: number) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`${url} did not answer within ${timeoutMs / 1000} s`);
}

function run(cmd: string, args: string[], env: NodeJS.ProcessEnv): Promise<number> {
  return new Promise((resolve) => {
    const proc = spawn(cmd, args, { stdio: "inherit", env });
    proc.on("exit", (code, signal) => resolve(code ?? (signal ? 1 : 0)));
  });
}

async function main(): Promise<number> {
  const bin = (name: string) => join(process.cwd(), "node_modules", ".bin", name);

  const migrated = await run(bin("tsx"), ["scripts/migrate.ts"], process.env);
  if (migrated !== 0) return migrated;

  // The Worker reads JWT_SECRET from this file; a temporary one keeps any
  // .dev.vars out of it.
  const workerEnv = join(work, "worker.env");
  writeFileSync(workerEnv, `JWT_SECRET=${secret}\n`, { mode: 0o600 });
  start("worker", bin("wrangler"), [
    "dev",
    "--ip", partyIp,
    "--port", partyPort,
    "--inspector-port", inspectorPort,
    "--env-file", workerEnv,
    "--persist-to", join(work, "state"),
    "--show-interactive-dev-session=false",
  ]);
  if (!skipApp) {
    start("app", bin("next"), ["start", "-H", appUrl.hostname, "-p", appUrl.port || "3000"]);
  }

  try {
    await waitFor(`http://${partyHost}/health`, 90_000);
    if (!skipApp) await waitFor(new URL("/api/health", appUrl).href, 90_000);
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    showLogs();
    return 1;
  }

  const [cmd, ...args] = command;
  const code = await run(cmd!, args, {
    ...process.env,
    NEXT_PUBLIC_PARTYKIT_HOST: partyHost,
    APP_URL: appUrl.origin,
  });
  if (code !== 0) showLogs();
  return code;
}

let exitCode = 1;
main()
  .then((code) => {
    exitCode = code;
  })
  .catch((err) => {
    console.error(err);
    showLogs();
  })
  .finally(async () => {
    await stopAll();
    rmSync(work, { recursive: true, force: true });
    process.exit(exitCode);
  });

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    void stopAll().then(() => {
      rmSync(work, { recursive: true, force: true });
      process.exit(130);
    });
  });
}
