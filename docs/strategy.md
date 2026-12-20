# Strategy

## What this fork is for

`Danathar/akmods` exists to give **`Danathar/zfs-aurora-complex`** and **`Danathar/zfs-kinoite-complex`** a working,
signed-capable ZFS akmod build path on Fedora kernels (including the `main` flavor upstream never builds ZFS for). Both
clone this fork's `main` at build time, unpinned by default, so a commit here can change the next build of either. It is
not a product, and not a general replacement for `ublue-os/akmods`.

## Principles

1. **Minimal delta from upstream.** Every difference is registered in [FORK-PATCHES.md](../FORK-PATCHES.md) with a
   reason and a remove-when. The goal is that `git merge upstream/main` stays mechanical. New capability goes in new
   fork-local files first; edits to upstream-owned files are a last resort.
2. **Serve the consumers.** P1/P2 (namespace, image-name-from-config) are load-bearing for `zfs-aurora-complex` and
   `zfs-kinoite-complex`; T1/T4/T6 keep their ZFS builds correct. A change that can't be justified by one of those
   consumers or by merge-friendliness doesn't belong.
3. **Fail loudly.** Don't force a green build with the kernel-compat override, don't swallow rate-limit responses, don't
   fall back silently to the test key in scheduled builds.
4. **Nothing is built here by default.** The fork's own build workflows stay disabled until signing secrets exist and a
   consumer needs a cache. An unconsumed daily image is pure cost (see retired T2).
5. **Upstream is read-only.** Contribute fixes upstream only by explicit human decision.

## ACMM stance

The Hive ACMM evaluation scores repo maturity. This fork targets **Level 6 (Autonomous) for the process layer** —
CI contract, agent instructions, guardrails, policies, metrics, runbook, task ledger, orchestration — while keeping the
*build* layer deliberately manual: nothing here may autonomously push images, enable disabled workflows, touch signing
material, or merge. Autonomy is bounded by [risk tiers](risk-tiers.md) and the
[review rubric](review-rubric.md); humans keep merge authority and secrets.

## How we know it's working

[PR metrics](metrics.md) (acceptance, time-to-merge, agent share, reverts), the [quality index](quality.md), and the
[agent-task ledger](agent-tasks/README.md). Review quarterly: are agents landing PRs that pass the rubric the first time,
and is the patch registry still short?

## Non-goals

Publishing our own akmod images by default, diverging from upstream's build design, owning kernel/OpenZFS compatibility
policy beyond keeping the gate honest.

## Status on 2026-12-20

Read on 2026-12-20 at `origin/main` = `2e3c6d0`, against `ublue-os/akmods` `main` = `9dfb074`. This is the first
reading on this page; it is left as it was read, and the next reading is a new dated section. "Fork-only commits" means
`git rev-list --no-merges upstream/main..origin/main`. "The command filter" means `.claude/` and
`tests/fixtures/gate-refusal-corpus.json`; "the build files" means `build_files/`, `Justfile`, `images.yaml`,
`Containerfile.in` and `fetch-kernel.sh`.

| measure | reading | how it was read |
|---|---|---|
| Consumers | `zfs-aurora-complex` and `zfs-kinoite-complex` (since 2026-08-04) both set `AKMODS_UPSTREAM_TRACK` to `main` and `AKMODS_UPSTREAM_REF` to `""`; the last completed `build.yml` run on `main` of each succeeded | `ci/defaults.json` in each repository; `gh run list --repo <consumer> --workflow build.yml --branch main --limit 5` |
| Fork-only commits | 190; 88 touch the command filter, 29 the build files | `git rev-list --no-merges --count upstream/main..origin/main -- <paths>` |
| Last 30 days | 63 since 2026-11-20; 24 command filter, 24 workflows, 6 build files | the same, with `--since=2026-11-20` |
| Upstream sync | 8 upstream commits not merged. #432, #434 and #436 ported three of them and Renovate already brought the cosign and digest bumps, so by content only upstream's new `codeql.yml` (ublue-os/akmods#666) is absent | `git log origin/main..upstream/main`, then each commit's files compared with `origin/main` |
| Patch register | 8 permanent, 7 active temporary (T1, T4, T6, T8, T9, T11, T13), 6 retired; no active entry's remove-when holds on upstream `main` | [FORK-PATCHES.md](../FORK-PATCHES.md), each remove-when checked with `git grep` on `upstream/main` |
| PR flow | 195 closed PRs, 96.9% merged, 0 reverts, median time to merge 0.08 h; last 30 days 70 closed, all agent-authored, 95.7% merged, 0 reverts | `node scripts/pr-metrics.mjs --stdout`, and with `--since 2026-11-20` |
| CI on `main` | `ci.yml` and `coverage-gate.yml`: the last 6 push runs succeeded | `gh run list --repo Danathar/akmods --workflow <file> --branch main --limit 6` |
| Nightly on `main` | `nightly-compliance.yml` failed 5 of its last 6 scheduled runs, each time only the `Policy check` job, because this copy of the shared refusal list was behind the one in `Danathar/atomic-image-builder` | the same `gh run list` with `--workflow nightly-compliance.yml`, then `gh run view <id> --repo Danathar/akmods --log-failed` |

What the reading says: the fork is meeting principle 1. The delta in the build files is three files, upstream fixes
arrive within a day or two, the register is current and nothing has been reverted. The change flow is now almost all
agent-authored and goes mostly to the command filter and workflows, not to the build. The nightly run goes red whenever
the canonical refusal list moves ahead of this copy; that is the cost of keeping the copy in step, not a build defect.
The gap this reading found was in the page itself: it named one consumer when two build from `main` (#445).
