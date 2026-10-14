# Visual regression

The comparison suite lives in `tests/visual`, separate from the live API E2E
suite and the manual route capture in `tests/e2e/visual-baseline.spec.ts`.
It uses real application HTML/CSS and `expect(page).toHaveScreenshot()`.
There are 28 comparisons: overview, populated customers, empty customers,
scanner, loyalty settings, loyalty preview, and the new customer dialog, each in light and dark themes
at 1440 x 1000 desktop and 375 x 812 touch/mobile viewports. The preview case
selects the gift-for-visits mode, then opens the mobile editor's preview tab or
the desktop preview dialog, covering the longer reward label and branded card.

## Run

Docker is the only host prerequisite. From the repository root:

```sh
npm run test:visual
# Or, without a host Node installation:
sh infrastructure/scripts/visual-test.sh
# Focus a comparison:
npm run test:visual -- --project=desktop-light --grep 'overview loaded'
```

The runner builds the current frontend in an isolated container and starts it
on port 3107 **inside that container**. It neither needs nor restarts the QA
stack. The checkout's `node_modules`, `.next`, and generated Next type files
are not mounted into the build. Only baselines and visual test reports are
mounted writable. No database, login credentials, or environment secrets are
needed. The first run downloads the image and dependencies; Docker caches
subsequent builds.

## Pinned environment

`tests/visual/Dockerfile` is the shared environment for developers and CI:

- Official `mcr.microsoft.com/playwright:v1.62.1-noble`, index digest
  `sha256:dcc5531e97840b9b5e794f2814476b21571c5124a3fca2267d73041f56e7580e`.
- Explicit `linux/amd64` on all hosts, including Apple Silicon.
- Image-provided Node 24.18.1 and npm 11.16.0; no host Node is used for testing.
- Playwright 1.62.1 from `npm ci` and the lockfile; bundled Chromium revision
  1234, version 151.0.7922.34. No host Chrome or floating browser install.
- Image-provided Linux fonts, headless Chromium, scale factor 1, `ru-RU`
  locale, UTC timezone, fixed browser date `2026-08-31T12:00:00Z`.
- Chromium `--disable-partial-raster`: complete tile rasterization avoids
  incremental repaint differences at rounded corners on long pages. With
  partial rasterization, desktop loyalty captures repeatedly differed by 3-8
  comparator pixels even after motion was disabled. Complete rasterization
  stabilized the same captures without changing application styles or tolerances.

The runtime check rejects other platforms, architectures and Playwright
versions. When upgrading Playwright, update the lockfile, image tag/digest,
runtime check and this record together, then regenerate and review all images.
Do not copy macOS screenshots into the Linux baseline directory.

## Determinism and comparison policy

`tests/visual/fixtures.ts` contains synthetic owners, workspaces, customers,
dates, metrics and settings, with longer Russian names to exercise wrapping.
The card preview uses the repository's fixed Tappix logo and reception photo;
image decoding is awaited, including the CSS background. A fresh context is used for each test. All API
traffic is intercepted; unknown endpoints or mutations fail the test, and
external resources are blocked and reported. The dummy proxy cookie is not a
real session. Tests wait for the relevant fixtures, loaded content, theme,
API compatibility indicator, fonts and decoded images before capture. Page
errors, alerts and loading states cannot silently become approved screenshots.

Screenshots cover the full page, including the application shell. Animations
are disabled and carets hidden through Playwright's screenshot options; no
content is masked and no replacement fonts or layout styles are injected.
`threshold: 0` and `maxDiffPixels: 0` allow no differing pixels under
Playwright's comparator. Comparison runs use `updateSnapshots: "none"`, so a
missing baseline fails instead of being automatically accepted. Retries are
disabled. These checks supplement the existing functional and accessibility
tests; mocked API fixtures do not establish backend correctness.

## Review and update

After an intentional UI change, wait for all relevant source changes to land
in the shared checkout, then run:

```sh
npm run test:visual:update
npm run test:visual
```

Review every changed PNG under `tests/visual/baselines/<project>/` alongside
the code change. Baselines belong in version control. A failing comparison
produces expected, actual and diff images plus a trace under
`tests/visual/artifacts/results/`; the HTML report is
`tests/visual/artifacts/report/index.html`. This ignored directory is separate
from the live E2E output so concurrent QA runs cannot erase visual evidence.
Fix nondeterministic fixtures or rendering before updating an unexpected diff.
Do not increase tolerances or mask affected UI to make the job pass.

`.github/workflows/visual-regression.yml` runs the same Docker script on an
Ubuntu 24.04 x64 runner for pull requests and pushes to main. It never updates
baselines; an additional runtime guard rejects snapshot updates when `CI` is
set. Reports upload even after failures. Upload errors emit an explicit warning
without failing successful comparisons (for example when artifact storage is
full); the screenshot test step always remains blocking. Repository
administrators can require the `visual-regression` check in branch protection.

## Validation record

The initial 28 Linux baselines were generated from the final release frontend
and lockfile, not the older QA image. Validation used the pinned image above:

- Generation: 28 passed. Strict `CI=1 npm run test:visual`: 28 passed.
- Formerly unstable desktop loyalty cases: 12 strict comparisons passed
  across three repetitions, with retries disabled.
- Negative CSS control: a temporary screenshot stylesheet changed the selected
  overview period button to `background: #ff0000 !important`. The comparison
  exited 1 with 3,399 differing pixels and expected/actual/diff artifacts.
- Missing-reference control: the same overview comparison used an empty
  temporary baseline path, exited 1, and did not create a reference PNG.
- CI snapshot-update attempts were rejected by the runtime guard.
- Temporary control configs and stylesheet were removed; their ignored evidence
  remains locally in `tests/visual/artifacts/negative-control/` and
  `tests/visual/artifacts/missing-baseline-final/`.
- After removing both controls, a second strict full run passed 28/28 in
  1.2 minutes. No update mode, retries, masks or pixel allowance were used.

Preview inspection covered overview, the 375px header, desktop/mobile loyalty,
the logo/photo card preview, scanner and the dark customer dialog. An existing
dark customer-dialog issue was reported to the release coordinator: its Cancel
label was effectively invisible against the white button. The subsequent
[launch polish](launch-polish-2026-09-30.md) corrects dialog colors and reviews
the six affected baselines (four customer dialogs and two desktop previews).
A baseline is not a claim that every existing design defect has been fixed.

Sources: [Playwright visual comparisons](https://playwright.dev/docs/test-snapshots)
and [official Docker guidance](https://playwright.dev/docs/docker).
