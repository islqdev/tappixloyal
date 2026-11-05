import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const business = join(root, "apps/business");
const requireBusiness = createRequire(join(business, "package.json"));
const pluginRequire = createRequire(requireBusiness.resolve("@next/eslint-plugin-next"));
const { getRootDirs } = pluginRequire("./utils/get-root-dirs.js");

test("Next root-directory discovery preserves its existing contract", () => {
  const fixture = mkdtempSync(join(tmpdir(), "tappix-lint-glob-"));
  try {
    for (const dir of ["apps/web/app", "apps/admin", "apps/.hidden"]) {
      mkdirSync(join(fixture, dir), { recursive: true });
    }
    writeFileSync(join(fixture, "apps/not-a-directory"), "fixture");
    const dirs = (rootDir) => getRootDirs({ cwd: fixture, settings: { next: { rootDir } } }).sort();
    const web = join(fixture, "apps/web");
    const admin = join(fixture, "apps/admin");
    assert.deepEqual(getRootDirs({ cwd: fixture, settings: {} }), [fixture]);
    assert.deepEqual(dirs(web), [web]);
    assert.deepEqual(dirs(`${web}/`), [`${web}/`]);
    assert.deepEqual(dirs(join(fixture, "apps/*")), [admin, web]);
    assert.deepEqual(dirs(join(fixture, "apps/{admin,web}")), [admin, web]);
    assert.deepEqual(dirs([web, 42, null, admin]), [admin, web]);
    assert.deepEqual(dirs(join(fixture, "missing/*")), []);
    assert.deepEqual(dirs(join(fixture, "apps/not-a-directory")), []);
    assert.deepEqual(dirs(web.replaceAll("/", "\\")), [web]);
    const relativeApps = relative(process.cwd(), join(fixture, "apps"));
    assert.deepEqual(dirs(`./${relativeApps}/*`), [`./${relativeApps}/admin`, `./${relativeApps}/web`]);
    assert.deepEqual(dirs("."), ["."]);
    assert.deepEqual(dirs("./"), ["./"]);
    assert.deepEqual(dirs(`!${web}`), []);
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});

test("only the reviewed Next plugin version uses the local adapter", () => {
  assert.equal(pluginRequire("../package.json").version, "16.3.8",
    "Review or remove the adapter when upgrading Next lint tooling");
  const { globSync } = pluginRequire("fast-glob");
  assert.equal(pluginRequire.resolve("fast-glob"), join(root, "packages/next-lint-glob/index.cjs"));
  assert.throws(() => globSync("apps/*", { onlyFiles: true }), /Unsupported/);
  assert.throws(() => globSync(["apps/*"], { onlyDirectories: true }), /Unsupported/);
  assert.throws(() => globSync("apps/*", { onlyDirectories: true, cwd: "/" }), /Unsupported/);
});

test("the vulnerable glob implementation is absent from the lockfile", () => {
  const lock = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8"));
  const forbidden = Object.keys(lock.packages).filter((path) =>
    /node_modules\/(braces|micromatch)$/.test(path) ||
    (path.endsWith("node_modules/fast-glob") && !lock.packages[path].link));
  assert.deepEqual(forbidden, [], "Remove the vulnerable implementation, not the audit check");
});

test("deeply nested brace patterns do not overflow the parser stack", () => {
  const fixture = mkdtempSync(join(tmpdir(), "tappix-glob-depth-"));
  try {
    const result = spawnSync(process.execPath, ["-e", `
      const { globSync } = require(process.argv[1]);
      const pattern = '{'.repeat(10000) + 'missing' + '}'.repeat(10000);
      if (globSync(pattern, { onlyDirectories: true }).length !== 0) process.exit(1);
    `, pluginRequire.resolve("fast-glob")], { cwd: fixture, timeout: 5000, encoding: "utf8" });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});

test("Next, accessibility and React Hooks lint rules still report violations", async () => {
  const { ESLint } = requireBusiness("eslint");
  const eslint = new ESLint({ cwd: business });
  const [result] = await eslint.lintText(`
    import { useState } from 'react';
    export default function Example({ enabled }) {
      if (enabled) useState(0);
      return <><script src="/example.js" /><img src="/example.png" /></>;
    }
  `, { filePath: join(business, "components/lint-security-fixture.tsx") });
  const rules = new Set(result.messages.map((message) => message.ruleId));
  for (const rule of ["@next/next/no-sync-scripts", "jsx-a11y/alt-text", "react-hooks/rules-of-hooks"]) {
    assert.ok(rules.has(rule), `Expected ${rule} to remain active`);
  }
});

test("the Next rule consuming glob results finds pages in a configured workspace", async () => {
  const fixture = mkdtempSync(join(tmpdir(), "tappix-next-pages-"));
  try {
    mkdirSync(join(fixture, "web/pages"), { recursive: true });
    writeFileSync(join(fixture, "web/pages/index.tsx"), "export default function Page() { return null; }");
    const { ESLint } = requireBusiness("eslint");
    const eslint = new ESLint({
      cwd: business,
      overrideConfig: {
        settings: { next: { rootDir: `${fixture}/*` } },
        rules: { "@next/next/no-html-link-for-pages": "error" },
      },
    });
    const [result] = await eslint.lintText('export default function Example() { return <a href="/">Home</a>; }',
      { filePath: join(business, "components/lint-pages-fixture.tsx") });
    assert.ok(result.messages.some((message) => message.ruleId === "@next/next/no-html-link-for-pages"));
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});

test("TypeScript project-service glob selection preserves allowed and rejected files", () => {
  const fixture = mkdtempSync(join(tmpdir(), "tappix-project-glob-"));
  const parser = requireBusiness("@typescript-eslint/parser");
  try {
    mkdirSync(join(fixture, "src"));
    writeFileSync(join(fixture, "tsconfig.json"), JSON.stringify({
      compilerOptions: { strict: true }, include: ["src/**/*.ts"],
    }));
    writeFileSync(join(fixture, "src/inside.ts"), "export const inside = 1;");
    const source = "export const value: number = 1;";
    for (const name of ["outside.ts", "rejected.ts"]) writeFileSync(join(fixture, name), source);
    const options = {
      tsconfigRootDir: fixture,
      projectService: { allowDefaultProject: ["outside.ts"] },
    };
    const result = parser.parseForESLint(source, { ...options, filePath: join(fixture, "outside.ts") });
    assert.ok(result.services.program, "Allowed default-project files must retain typed lint services");
    assert.throws(() => parser.parseForESLint(source, { ...options, filePath: join(fixture, "rejected.ts") }),
      /not found by the project service/);
  } finally {
    parser.clearCaches();
    rmSync(fixture, { recursive: true, force: true });
  }
});
