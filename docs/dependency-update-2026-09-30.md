# Security dependency update

2026-09-30. This records the dependency slice, not a production-release verdict.

| Package | Before | After | Reason |
|---|---|---|---|
| next / eslint-config-next | 16.2.12 | 16.3.7 | Patched Next release, matched lint configuration |
| sharp override | 0.35.3 | 0.35.4 | Patched bundled image codecs |
| vitest | 3.2.7 | 4.1.11 | Patched mocker; avoid unrelated Vitest 5 migration |
| vite | Implicit 7 and 8 trees | Explicit 8.2.1 dev dependency | Compatible shared version for Vitest 4 and plugin-react 6 |
| js-yaml / undici | Vulnerable locked versions | Updated within existing ranges | Remaining dev-tooling audit findings |

Sources reviewed: [Next release](https://github.com/vercel/next.js/releases/tag/v16.3.7),
[sharp release](https://github.com/lovell/sharp/releases/tag/v0.35.4),
[Vitest migration guide](https://vitest.dev/guide/migration/),
[js-yaml release](https://github.com/nodeca/js-yaml/releases/tag/4.3.2),
[undici release](https://github.com/nodejs/undici/releases/tag/v7.29.1).

Installation used `--ignore-scripts`; no new or version-changed package with
`hasInstallScript` was introduced. npm 10 hit an internal Arborist `edgesOut`
exception while resolving the upgrade. npm 11.20.0 was invoked temporarily,
without replacing the system npm. A subsequent clean `npm ci --ignore-scripts`
with the normal npm in the isolated QA worktree passed. No `--force` or
`--legacy-peer-deps` was used.

`npm audit` after the updates: **0 known vulnerabilities**. This does not certify
the application, its Go dependencies, container OS packages or undisclosed issues.
CI now runs `npm audit --audit-level=high`; future advisory updates can fail it.
Application regression/build results belong in the current release-readiness report.

## Go toolchain

The previous cached `golang:1.25-alpine` resolved to Go 1.25.12. Govulncheck
reported six reachable standard-library findings, fixed in 1.25.13 or later.
The build, local test command and CI now pin **Go 1.26.8**, a supported branch;
the crypto update raises the module's minimum language version to 1.26.0. See the official
[Go release history](https://go.dev/doc/devel/release).
CI also runs the pinned `govulncheck@v1.8.0`. Final scan results are recorded in
release readiness after verification; a downloaded tool alone is not a pass.

`golang.org/x/crypto` is updated from 0.37.0 to 0.56.0, with its required sync/text
versions. The initial symbol scan on Go 1.26.8 passed, but module scanning also
identified old SSH advisories in unused packages. The crypto update removes
fixable module findings. The unmaintained openpgp package has no patch and must
remain unimported; symbol/import reachability is verified separately.

Final Go 1.26.8 scan with current modules: zero reachable findings and zero affected
imported packages. Module-only scan retains
[GO-2026-5932](https://pkg.go.dev/vuln/GO-2026-5932) in unused openpgp packages;
no fixed version is listed. This is not a claim of zero module advisories.
The full race suite passed with PostgreSQL/Redis and a disposable email database.
