#!/usr/bin/env node
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { databaseSnapshot, verifyBackup } from "./verify-production-backup.mjs";

// Deliberately independent of Compose, .env files, and shared E2E credentials.
if (process.env.TAPPIX_LAUNCH_LIVE !== "isolated") {
  console.error("Opt in with TAPPIX_LAUNCH_LIVE=isolated. Creates only a private disposable stack.");
  process.exit(2);
}
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const run = `tappix-launch-live-${randomUUID()}`;
const label = "tappix.qa.launch-live";
const origin = "http://127.0.0.1:19188";
const releaseAudit = process.env.TAPPIX_LAUNCH_AUDIT === "1";
const useCaddy = releaseAudit || process.env.TAPPIX_LAUNCH_PROXY === "caddy";
const output = resolve(root, "artifacts", run);
mkdirSync(output, { recursive: true });
const created = [];
const networks = [];
let child;
let restoreCleanup;
let phase = "preflight";
const manifest = { run, origin, startedAt: new Date().toISOString(), sourceProject: "tappixpr20260928", images: {}, status: "running" };
manifest.releaseAudit = releaseAudit;
function docker(args, input) {
  try {
    return execFileSync("docker", args, { input, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"], timeout: 60_000 }).trim();
  } catch {
    // Do not print command arguments, environment, SQL, or Docker logs.
    throw new Error(`Docker operation failed during ${phase} (${args[0]}).`);
  }
}
function start(service, image, options = [], command = [], network = run) {
  const name = `${run}-${service}`;
  created.push(name);
  docker(["create", "--pull=never", "--name", name, "--label", `${label}=${run}`,
    "--network", network, "--network-alias", service, ...options, image, ...command]);
  if (network !== run) docker(["network", "connect", run, name]);
  docker(["start", name]);
  return name;
}
async function until(check, timeout = 60_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    try { if (await check()) return; } catch { /* Service is still starting. */ }
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  throw new Error(`Readiness timed out during ${phase}.`);
}
function cleanup() {
  phase = "cleanup";
  const failures = [];
  for (const name of [...created].reverse()) {
    try {
      if (!docker(["ps", "--all", "--filter", `name=^/${name}$`, "--format", "{{.Names}}"])) continue;
      if (docker(["inspect", "--format", `{{index .Config.Labels "${label}"}}`, name]) !== run) throw new Error("Ownership mismatch");
      docker(["rm", "--force", "--volumes", name]);
    } catch { failures.push(name); }
  }
  for (const network of [...networks].reverse()) {
    try {
      if (!docker(["network", "ls", "--filter", `name=^${network}$`, "--format", "{{.Name}}"])) continue;
      if (docker(["network", "inspect", "--format", `{{index .Labels "${label}"}}`, network]) !== run) throw new Error("Ownership mismatch");
      docker(["network", "rm", network]);
    } catch { failures.push(network); }
  }
  manifest.cleanupFailures = failures;
}
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => {
    if (child) child.kill(signal);
    else {
      try { restoreCleanup?.(); } finally { cleanup(); process.exit(130); }
    }
  });
}
try {
  // Inspect only public identity metadata of the explicitly authorized QA stack.
  for (const service of ["api", "web"]) {
    const image = process.env[`TAPPIX_LAUNCH_${service.toUpperCase()}_IMAGE`];
    if (image) {
      manifest.images[service] = docker(["image", "inspect", "--format", "{{.Id}}", image]);
      continue;
    }
    if (releaseAudit) throw new Error("Release audit requires explicitly built API and web images.");
    const name = `tappixpr20260928-${service}-1`;
    if (docker(["inspect", "--format", '{{index .Config.Labels "com.docker.compose.project"}}', name]) !== "tappixpr20260928") throw new Error("QA project mismatch");
    manifest.images[service] = docker(["inspect", "--format", "{{.Image}}", name]);
  }
  for (const image of ["postgres:17-alpine", "redis:7-alpine", useCaddy ? "caddy:2.10-alpine" : "nginx:1.29-alpine"]) {
    manifest.images[image] = docker(["image", "inspect", "--format", "{{.Id}}", image]);
  }
  phase = "private network";
  networks.push(run);
  docker(["network", "create", "--internal", "--label", `${label}=${run}`, run]);
  networks.push(`${run}-ingress`);
  docker(["network", "create", "--label", `${label}=${run}`, `${run}-ingress`]);
  phase = "private database";
  const dbPassword = randomBytes(24).toString("hex");
  const postgres = start("postgres", manifest.images["postgres:17-alpine"], [
    "--tmpfs", "/var/lib/postgresql/data", "--env", "POSTGRES_USER=launch_live",
    "--env", "POSTGRES_DB=launch_live", "--env", `POSTGRES_PASSWORD=${dbPassword}`,
  ]);
  await until(() => docker(["exec", postgres, "pg_isready", "-h", "127.0.0.1", "-U", "launch_live", "-d", "launch_live"]).includes("accepting connections"));
  docker(["exec", "-i", postgres, "psql", "-X", "-q", "-v", "ON_ERROR_STOP=1", "-U", "launch_live", "-d", "launch_live"],
    "CREATE TABLE schema_migrations (version varchar(32) PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now());");
  const migrations = readdirSync(resolve(root, "apps/api/migrations")).filter(name => name.endsWith(".up.sql")).sort();
  for (const migration of migrations) {
    phase = `fresh database migration ${migration}`;
    const version = migration.match(/^(\d+)_/)?.[1];
    if (!version) throw new Error("Invalid migration filename");
    docker(["exec", "-i", postgres, "psql", "-X", "-q", "-v", "ON_ERROR_STOP=1", "-U", "launch_live", "-d", "launch_live"], readFileSync(resolve(root, "apps/api/migrations", migration)));
    docker(["exec", "-i", postgres, "psql", "-X", "-q", "-v", "ON_ERROR_STOP=1", "-U", "launch_live", "-d", "launch_live"],
      `INSERT INTO schema_migrations(version) VALUES('${version}');`);
  }
  manifest.migrations = migrations.length;
  phase = "restricted runtime database role";
  const runtimePassword = randomBytes(24).toString("hex");
  docker(["exec", "-i", postgres, "psql", "-X", "-q", "-v", "ON_ERROR_STOP=1", "-U", "launch_live", "-d", "launch_live"],
    `CREATE ROLE launch_runtime LOGIN BYPASSRLS PASSWORD '${runtimePassword}';
     REVOKE CREATE ON SCHEMA public FROM PUBLIC;
     GRANT USAGE ON SCHEMA public TO launch_runtime;
     GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO launch_runtime;
     GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO launch_runtime;`);
  manifest.runtimeDatabaseRole = "restricted DML service role with explicit BYPASSRLS; not owner";
  phase = "private application";
  start("redis", manifest.images["redis:7-alpine"]);
  start("api", manifest.images.api, [
    "--env", "APP_ENV=development", "--env", "HTTP_ADDR=:8080",
    "--env", `DATABASE_URL=postgres://launch_runtime:${runtimePassword}@postgres:5432/launch_live?sslmode=disable`,
    "--env", "REDIS_ADDR=redis:6379", "--env", `JWT_SECRET=${randomBytes(32).toString("hex")}`,
    "--env", `APP_URL=${origin}`, "--env", `WEB_ORIGIN=${origin}`, "--env", "OTP_DEV_MODE=false",
    "--env", "SMTP_HOST=", "--env", "TELEGRAM_BOT_TOKEN=", "--env", "WHATSAPP_ACCESS_TOKEN=",
    "--env", "TAPPIX_POS_INTEGRATIONS_ENABLED=false", "--env", "UPLOAD_DIR=/tmp/uploads",
  ]);
  start("web", manifest.images.web, ["--env", "NODE_ENV=production", "--env", "PORT=3000"]);
  if (useCaddy) {
    start("caddy", manifest.images["caddy:2.10-alpine"], [
      "--publish", "127.0.0.1:19188:80", "--env", "APP_DOMAIN=http://:80",
      "--env", "ACME_EMAIL=audit@example.test", "--mount",
      `type=bind,source=${resolve(root, "infrastructure/caddy/Caddyfile")},target=/etc/caddy/Caddyfile,readonly`,
    ], [], `${run}-ingress`);
  } else start("nginx", manifest.images["nginx:1.29-alpine"], [
    "--publish", "127.0.0.1:19188:80", "--mount",
    `type=bind,source=${resolve(root, "infrastructure/nginx/nginx.conf")},target=/etc/nginx/nginx.conf,readonly`,
  ], [], `${run}-ingress`);
  await until(async () => (await fetch(`${origin}/health`, { signal: AbortSignal.timeout(2000) })).ok &&
    (await fetch(`${origin}/login`, { signal: AbortSignal.timeout(2000) })).ok);
  if (useCaddy) {
    phase = "proxy spoof protection";
    const quota = [];
    for (const ip of ["198.51.100.1", "198.51.100.2"]) {
      const probe = await fetch(`${origin}/api/v1/unknown-traffic-probe`, { headers: { "X-Real-IP": ip }, signal: AbortSignal.timeout(2000) });
      const remaining = probe.headers.get("x-ratelimit-remaining");
      if (!remaining || probe.status >= 500) throw new Error("Missing proxy rate protection");
      quota.push(Number(remaining));
      await probe.arrayBuffer();
    }
    if (quota[1] !== quota[0] - 1) throw new Error("Forwarded IP spoof bypassed shared quota");
    manifest.proxySpoofProtection = "passed";
  }
  writeFileSync(resolve(output, "manifest.json"), JSON.stringify(manifest, null, 2));
  console.log(`Private live test ready: ${origin}. Evidence: artifacts/${run}`);
  phase = "browser workflow";
  const status = await new Promise((done, reject) => {
    child = spawn(process.execPath, [resolve(root, "node_modules/@playwright/test/cli.js"), "test",
      "tests/e2e/platform-launch-live.spec.ts",
      ...(releaseAudit ? ["tests/e2e/release-new-user.spec.ts", "tests/e2e/marketing-home.spec.ts", "tests/e2e/marketing-locales.spec.ts", "tests/e2e/loyalty-demo.spec.ts", "tests/e2e/reward-celebration.spec.ts"] : []),
      "--project=desktop", "--workers=1", "--retries=0",
      "--reporter=line", `--output=${resolve(output, "browser")}`], {
      cwd: root, stdio: "inherit", env: { ...process.env, E2E_BASE_URL: origin,
        TAPPIX_LAUNCH_RUN: run, TAPPIX_LAUNCH_PG: postgres, TAPPIX_LAUNCH_EVIDENCE: output },
    });
    child.once("error", reject);
    child.once("exit", code => { child = undefined; done(code ?? 1); });
  });
  if (status === 0) {
    phase = "backup and isolated restore";
    // Freeze the synthetic source so every fingerprint describes the dump snapshot.
    docker(["stop", `${run}-api`]);
    const expected = await databaseSnapshot(postgres, "launch_live", "launch_live");
    docker(["exec", postgres, "pg_dump", "-U", "launch_live", "-d", "launch_live",
      "--format=custom", "--no-owner", "--no-privileges", "--file=/tmp/launch.dump"]);
    const archive = resolve(output, "launch.dump");
    docker(["cp", `${postgres}:/tmp/launch.dump`, archive]);
    chmodSync(archive, 0o600);
    writeFileSync(`${archive}.sha256`, `${createHash("sha256").update(readFileSync(archive)).digest("hex")}  launch.dump\n`);
    const restored = await verifyBackup(archive, expected, { registerCleanup: cleanup => { restoreCleanup = cleanup; } });
    writeFileSync(resolve(output, "backup-restore.json"), JSON.stringify(restored, null, 2));
    manifest.backupRestore = restored.status;
  }
  manifest.status = status === 0 ? "passed" : "failed";
  process.exitCode = status;
} catch (error) {
  manifest.status = "blocked";
  manifest.failedPhase = phase;
  console.error(error.message);
  process.exitCode = 1;
} finally {
  cleanup();
  manifest.finishedAt = new Date().toISOString();
  writeFileSync(resolve(output, "manifest.json"), JSON.stringify(manifest, null, 2));
  if (manifest.cleanupFailures.length) {
    console.error("Private resource cleanup incomplete; see manifest.json.");
    process.exitCode = 1;
  }
  console.log(`Live test ${manifest.status}; evidence: artifacts/${run}`);
}
