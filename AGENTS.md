# Repository working rules

## GitHub Actions budget

- Run tests, builds and verification locally by default.
- Local branches and commits are allowed as usual.
- Before a push that can trigger GitHub Actions, obtain Armat's explicit approval
  for that push. Previous general permission to push does not override this rule.
- Do not manually dispatch, rerun or otherwise start GitHub Actions without his
  explicit approval. Do not use remote CI as a substitute for local checks.
- A PR merge that starts Actions also requires approval; do not enable auto-merge
  as a workaround.
- Keep unapproved changes committed locally and report what was checked and what
  still needs CI. Do not label canceled or unrun checks as passed.
- Preserve the existing checks and quality gates; saving minutes is not permission
  to disable tests, weaken workflows or bypass branch protection.

Armat reported approximately 190 Actions minutes remaining on 2026-11-05. This is
context for the rule, not a verified live balance or authorization to spend it.
