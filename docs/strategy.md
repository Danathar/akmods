# Strategy

## What this fork is for

`Danathar/akmods` exists to give **`Danathar/zfs-aurora-complex`** and **`Danathar/zfs-kinoite-complex`** a working,
signed-capable ZFS akmod build path on Fedora kernels (including the `main` flavor upstream never builds ZFS for). Both
clone this fork's `main` as source and rewrite the `main.zfs` target the same way. It is not a product, and not a general
replacement for `ublue-os/akmods`.

## Principles

1. **Minimal delta from upstream.** Every difference is registered in [FORK-PATCHES.md](../FORK-PATCHES.md) with a
   reason and a remove-when. The goal is that `git merge upstream/main` stays mechanical. New capability goes in new
   fork-local files first; edits to upstream-owned files are a last resort.
2. **Serve the consumers.** P1/P2 (namespace, image-name-from-config) are load-bearing for `zfs-aurora-complex` and
   `zfs-kinoite-complex`; T1/T4/T6 keep their ZFS builds correct. A change that can't be justified by either consumer or
   by merge-friendliness doesn't belong.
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

Read on 2026-12-20 at `origin/main` = `2e3c6d0`, with `ublue-os/akmods` `main` at `9dfb074`. Left as it was read; the
next reading is a new dated section, not an edit. "Fork-only commits" are non-merge commits reachable from this fork's
`main` and not from upstream's (`git rev-list --no-merges upstream/main..origin/main`). "The command filter" means
`.claude/` and `tests/fixtures/gate-refusal-corpus.json`, the list of commands the hook must refuse. "Build files"
means `build_files/`, `Containerfile.in`, `Justfile` and `images.yaml`. "Last 30 days" means since 2026-11-20 00:00 UTC.

| measure | reading | how it was read |
|---|---|---|
| Consumers | two repositories build from this fork's `main`, unpinned: `Danathar/zfs-aurora-complex` and `Danathar/zfs-kinoite-complex` (first built from it on 2026-08-04). Each has `AKMODS_UPSTREAM_REPO` set to this fork, `AKMODS_UPSTREAM_TRACK` = `main`, `AKMODS_UPSTREAM_REF` = `""` | `ci/defaults.json` in each consumer |
| Fork-only commits | 190; 88 touch the command filter, 29 the build files | `git rev-list --count --no-merges upstream/main..origin/main -- <paths>` |
| Last 30 days | 66 fork-only commits; 25 touch the command filter, 7 the build files, 25 the workflows | the same, with `--since="2026-11-20 00:00 UTC"` and `.github/workflows` for the workflows |
| Pull requests | 195 closed, 96.9% merged, 0 reverts, median time to merge 0.08 h. Last 30 days: 70 closed, 100% agent-authored, 95.7% merged, 0 reverts | `node scripts/pr-metrics.mjs --stdout` and the same with `--since 2026-11-20` |
| Upstream sync | 8 upstream commits not merged. Three upstream fixes were ported as #432, #434 and #436, and Renovate already brought the cosign and digest bumps. This fork has no `codeql.yml`; upstream's change to it (ublue-os/akmods#666) is not here | `git log origin/main..upstream/main` |
| Patch register | 8 permanent (P1 to P8), 7 active temporary (T1, T4, T6, T8, T9, T11, T13), 6 retired. No active entry's remove-when holds on upstream `main` today | [FORK-PATCHES.md](../FORK-PATCHES.md) |
| CI on `main` | `ci.yml` and `coverage-gate.yml`: the last 6 push runs of each succeeded | `gh run list --repo Danathar/akmods --workflow <file> --branch main --limit 6` |
| Nightly on `main` | `nightly-compliance.yml` failed on 5 of its last 6 scheduled runs; each time only the `Policy check` job, because this fork's copy of the shared refusal list is behind the one in `Danathar/atomic-image-builder` | the same `gh run list` with `--workflow nightly-compliance.yml`, then `gh run view <id> --repo Danathar/akmods --json jobs` |
| Consumers' builds | the last completed `build.yml` runs on `main` of both consumers succeeded | `gh run list --repo <consumer> --workflow build.yml --branch main --limit 3` |

What the reading says: the fork is healthy. The delta from upstream is small, upstream fixes were ported within a day or
two, and no merged change has been reverted. A bad merge here can break two images, not one, which is why the purpose
and principle 2 above name both consumers. About a third of the fork-only commits maintain the command filter, and the
nightly run went red each time the shared refusal list moved ahead of this copy. Since 2026-12-25 it goes red only when
this copy matches no version of that list from the last 7 days (Danathar/atomic-image-builder#966).
