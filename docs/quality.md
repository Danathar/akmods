# Quality index

Where quality signals for this fork come from and how to read them. Rubric for reviewers:
[review-rubric.md](review-rubric.md). Metric definitions: [metrics.md](metrics.md).

## Important context

This fork's own `Build * akmods` and Cleanup workflows are **disabled**, and no repository secrets exist
([FORK-PATCHES.md](../FORK-PATCHES.md), "Operational state"). So a green check here proves the *code and
tooling* are sound; it does **not** prove a real kernel/akmod build works. Real builds run in the consumer,
`Danathar/zfs-aurora-complex`, which clones this repo and runs `just` from it.

## Signals

| Signal | Where | What a failure means | First action |
|---|---|---|---|
| `Lint (shellcheck)` | `.github/workflows/ci.yml` | A tracked shell script has a defect: fork-owned files fail on any finding, upstream-owned ones only on errors (see `.shellcheckrc`). | `tests/lint-shellcheck.sh`, which applies the same two tiers (plain `shellcheck` on an upstream-owned file also prints findings CI ignores). |
| `Lint (actionlint)` | `ci.yml` | Workflow syntax / expression / pinning problem. | `actionlint` locally. |
| `Unit tests (bats)` | `ci.yml` | Behaviour of a shell function regressed (e.g. the ZFS configure-argument gate, P2 name lookup). | `tests/install-tools.sh "$HOME/.local/bin"` for the pinned `just` and `yq`, then `npx --yes bats@1.11.1 tests/unit`; without them on `PATH` the tests that need them are skipped, not run. |
| `E2E (fedora container)` | `ci.yml` | Scripts fail in a real Fedora userland (missing `git`/`jq`-class gaps). | Read the job log; reproduce with `tests/e2e/run.sh` **in CI only** on shared hosts. |
| `Coverage gate` | `coverage-gate.yml` | Test coverage fell under `.coverage-thresholds.json`, or its bats test floor is under 80% of the test count. | Add tests, or raise `bats.floor.tests`; never lower a threshold to pass. |
| `Agent tooling (node --test)` | `agent-tooling.yml` | A Node script or hook (`scripts/`, `.claude/hooks/`) is broken. | `node --test`. |
| `Mutation check on changed lines (advisory)` | `agent-tooling.yml` (pull requests only; never required) | A changed line of the guard hook, its reader or a `scripts/*.mjs` script can be broken without any test failing. | Read the step summary; add a test, or accept the survivor in `.mutation-survivors.json`. See [below](#mutation-check-on-changed-lines). |
| `policy-check` | `policy-check.yml` | A change violates the policies in `policies/` / [risk tiers](risk-tiers.md). | Read the check's message; fix the change, not the policy. |
| `Analyze GitHub Actions` | `codeql.yml` (upstream's; pull requests, pushes to `main` and weekly; never required) | CodeQL found a problem in a workflow file. | Open the alert in the repository's code scanning page. |
| Scorecard | `scorecard.yml` (P4) | Supply-chain posture changed; see README "Supply-chain scorecard". | Open the run summary. |
| PR metrics | `pr-metrics.yml`, [`docs/metrics/`](metrics/README.md) | Trend, not gate: acceptance, TTM, agent share, reverts. | Compare latest snapshot to previous. |
| Agent audit / nightly compliance | `agent-audit.yml`, `nightly-compliance.yml` | Agent activity or repo invariants drifted. | See [ai-ops-runbook.md](ai-ops-runbook.md). |
| `signature` | `agent-signature.yml` (pull requests from the Hive App or an `ai-fix/` branch only; advisory, never required) | An open agent PR's description has no attribution line (normally `— hive: agent=<name> ...`), which the weekly agent audit would flag after merge, when it can no longer be fixed. | `node scripts/check-pr-signature.mjs` with the description in `PR_BODY`; usually the fix is adding the line to the PR description, which reruns the check. |
| Auto issues | `auto-issues.yml` (weekly) | Upstream has commits the fork has not merged for a week or more, or the condition for removing fork patch T6 is met. It opens, refreshes and closes one issue per signal. | Follow the issue: the upstream merge procedure in [AGENTS.md](../AGENTS.md), or the T6 entry of [FORK-PATCHES.md](../FORK-PATCHES.md). |
| Auto-QA | `auto-qa.yml` (weekly) | The Node tests failed as its smoke check, or a workflow in `.github/auto-qa-tuning.json` flaked often enough on `main` that it proposes a retry change. | Read the `Auto-QA: flaky-check tuning proposed` issue and apply its diff in a pull request. |

## Lines of the guard no test runs

The mutation check only looks at lines a pull request changes, so a refusal in the guard hook that no test
ever reaches stays unnoticed once it has merged: four such refusals (`git config edit`, `git config
rename-section`, `gh repo <write>` without the fork as its target, and the command `distrobox-host-exec` runs
on the host) could each be deleted with every test still passing. `lcov_areas` in `.coverage-thresholds.json`
caps how many lines of `.claude/hooks/guard-bash.mjs` and `.claude/hooks/shell-reader.mjs` the node tests may
leave unrun. The `Agent tooling (node --test)` job in `agent-tooling.yml` runs this check on every pull request
and push to `main`, in a step named `Lines of the guard no test runs`. To check it locally:

```bash
node --test --experimental-test-coverage \
  --test-coverage-include='.claude/hooks/guard-bash.mjs' --test-coverage-include='.claude/hooks/shell-reader.mjs' \
  --test-reporter=dot --test-reporter-destination=stdout \
  --test-reporter=lcov --test-reporter-destination=/tmp/node.lcov
node scripts/coverage-gate.mjs --lcov /tmp/node.lcov
```

Above the ceiling, add a test that reaches the new lines. Lowering a ceiling is routine; raising one needs a
reason in the commit message.

## Mutation check on changed lines

Every guard-hook fix that merged here was later found, by a hand mutation audit, to have changed lines the
tests did not notice when they were broken (#120, #129, #133, #136, #149, #165), and each needed a separate
test-only PR. The reader is also copied byte-identical into other repositories, so an unpinned line here is
unpinned everywhere. The `mutation` job in `agent-tooling.yml` does that audit on each pull request (#192).

- **What it mutates:** only the added and changed lines (`git diff -U0 <base>...HEAD`) of
  `.claude/hooks/*.mjs` and `scripts/*.mjs`. Tests are never mutated.
- **Which tests it runs:** [StrykerJS](https://stryker-mutator.io/) `@stryker-mutator/core` (version pinned in `.github/workflows/agent-tooling.yml`) with its
  built-in `command` test runner, so the tests stay plain `node --test` files. Hook files run against
  `node --test .claude/hooks/tests/guard-bash.test.mjs scripts/tests/gate-refusal-corpus.test.mjs`; a script
  `scripts/<name>.mjs` runs against `scripts/tests/<name>.test.mjs`, and a changed script without one is
  reported. `scripts/tests/shell-reader.test.mjs` is never in a command: it pins the reader's sha256, so it
  fails for every mutant and would count each one as killed.
- **No dependency:** CI installs the pinned Stryker with `npm install --prefix "$RUNNER_TEMP/stryker"
  --no-save --ignore-scripts`, outside the checkout; the repository has no `package.json`.
  `scripts/mutation-check.mjs` is dependency-free and `stryker.config.mjs` holds the Stryker settings.
- **Result:** exit 0 means no new survivor, 1 a new survivor (each listed in the step summary with a
  ready-to-fill ledger entry), 2 the check could not run. The job has `continue-on-error: true`, is never a
  required check, is skipped for `chore: sync upstream` pull requests, and has a 45 minute timeout (a full
  guard test run is about 15 s and runs once per mutant; a typical hook fix is 100 to 300 mutants).
- **Time budget:** the job passes `--budget-minutes 35`, so a large change cannot run into the 45 minute job
  timeout, which would end the job as `cancelled` and block the merge (#216). At the budget the Stryker run in
  progress is killed with its test processes, the remaining groups are skipped, and the log, a `::warning::`
  annotation and the step summary say the results are incomplete; survivors found in the groups that finished,
  and among the mutants the cut-off group finished, are still reported and the exit status is the usual 0 or 1.
  Stryker writes its JSON report only at the end, so the cut-off group's finished mutants come from the files its
  built-in `event-recorder` reporter writes as each mutant finishes (`reports/mutation/<group>-events/`). Without
  the option there is no limit.
- **What to do with a survivor:** add a test that fails on it. If it is equivalent (behaves the same) or
  harmless over-refusal (the guard refuses more, never less), add the printed entry to
  `.mutation-survivors.json` with a real reason. Entries match on file, mutator, original and replacement
  text, not on line numbers, so they survive edits elsewhere in the file. A survivor that lets the guard
  allow a command it should refuse is never accepted.
- **By hand:** install Stryker the same way into a temporary directory, then
  `node scripts/mutation-check.mjs --base origin/main --stryker <dir>/node_modules/.bin/stryker`.
  `--dry-run` prints the Stryker runs without starting them; `--report <file>` checks existing Stryker JSON
  reports against the ledger.

## Reading them together

1. **Required checks red** → fix before anything else; do not merge around them.
2. **All green but the change touches P1/P2/T1/T4/T6 or signing** → green is necessary, not sufficient: confirm by the
   [rubric](review-rubric.md), and note that the consumer repo is the real end-to-end test.
3. **Metrics trending badly** (acceptance down, p90 TTM up, any revert) → look for a recurring rubric item agents miss and
   fix it at the source (AGENTS.md, a policy, or a test).

Each non-trivial incident should end with a regression test or a rubric/policy line, not just a fix.
