# Fork patch registry

Every deliberate difference between this fork and [`ublue-os/akmods`](https://github.com/ublue-os/akmods) is listed here.
The point is that an upstream merge is a mechanical operation: after `git merge upstream/main`, walk this
file top to bottom and confirm each entry either still applies, is now redundant, or can be dropped.

Regenerate the delta this file describes with:

```
git fetch upstream
git diff upstream/main...HEAD
```

Patches are grouped by whether they are **permanent** (fork identity — they will never go upstream and
should survive every merge) or **temporary** (working around a bug, a gap, or a version skew — each has a
stated condition under which it should be deleted).

---

## Permanent

### P1 — Publish into this fork's GHCR namespace

- **Files:** `images.yaml` (`akmods-base` anchor, `org:`)
- **What:** `org: ublue-os` → `org: danathar`.
- **Why:** every image name in `images.yaml` is assembled as `<registry>/<org>/<name>`. Left at
  `ublue-os`, `just push` from this fork targets `ghcr.io/ublue-os/...` and the registry returns 403,
  because the fork's `GITHUB_TOKEN` has no write access to the upstream org.
- **This value is inert; the push path that uses it is not.** `zfs-aurora-complex` sets `org`
  explicitly on the `main.zfs` node it rewrites (see P2), so the consumer never reads *this* anchor's
  `org` — that is the narrow sense in which the value is unexercised. The `Justfile`'s push recipe
  itself runs against a real registry on every cache rebuild that consumer triggers. Keep the value so
  the destination is already correct for any target the consumer does not rewrite, and for a local
  `just push`. This bullet previously said "nothing pushes anywhere" and that it had "*never* run
  against a real registry"; both were wrong — see the operational state section.
- **Merge note:** upstream touches this anchor whenever it adds a field. Keep `org`, take everything else.

### P2 — Image name comes from `images.yaml`, not the target name

- **Files:** `Justfile` (`akmods_name`)
- **What:** upstream hardcodes `akmods_name := 'akmods' + '-<target>'`. This fork reads
  `.images.<version>.<flavor>.<target>.name`, with an `AKMODS_IMAGE_NAME` environment override.
- **Why:** `zfs-aurora-complex` rewrites the `main.zfs` block in `images.yaml` at build time (see
  `ci_tools/akmods_configure_zfs_target.py` in that repo) to publish under a different image name
  (`zfs-aurora-complex-akmods`). Deriving the name from the config lets that repo control the publish
  destination without patching the `Justfile` on every run.
- **Merge note:** this is the single most load-bearing patch in the fork. If an upstream merge silently
  reverts it, `zfs-aurora-complex` starts publishing to the wrong image name.

### P3 — Fork README

- **Files:** `README.md`
- **What:** eight changes against upstream's README:
  1. `# ublue-os akmods` → `# akmods (Danathar fork)`, and the per-flavor build badges dropped (they
     pointed at upstream's workflow runs, which say nothing about this fork).
  2. A "Why This Fork Exists" section — what this fork feeds and which patches are load-bearing.
  3. A "Supply-chain scorecard" section documenting how to read the results produced by P4.
  4. A "This fork's workflows publish no images" callout above "How it's organized".
  5. The Hive badge row directly under the title (CI, Coverage gate, Nightly compliance, the existing
     Scorecard badge, Ask DeepWiki, Hive, ACMM L6, AI assisted, licence).
  6. "Maintained with Hive (ACMM L6)" and "About this project" sections between "Supply-chain
     scorecard" and "How it's organized", so all fork-only text stays in one block above upstream's.
  7. Upstream's one-line description under the title ("OCI images providing a set of cached kernel RPMs
     and extra kernel modules to Universal Blue images...") is replaced by a fork-specific one-liner: a
     personal fork of `ublue-os/akmods` that feeds `zfs-aurora-complex` and publishes no images. Keep the
     fork's line on upstream sync.
  8. The sentence "A `coreos-stable` ZFS job that fails for this unsupported-kernel reason prints a
     pointer to this section." sits at the end of "Pinning the coreos-stable kernel", not at the end of
     "CoreOS kernel floor" where upstream puts it. The failure message in
     `build_files/zfs/build-kmod-zfs.sh` (`suggest_coreos_stable_kernel_pin`) links to
     `README.md#pinning-the-coreos-stable-kernel`, and a floor raises the kernel, which cannot help a
     kernel that is already too new for OpenZFS. Upstream's floor placement came in with the upstream
     floor commit 90628ef; the fork kept the pinning placement until sync merge 270df53 moved it (#500).
- **Deliberately *not* changed:** the `COPY --from=ghcr.io/ublue-os/...` and
  `cosign verify ... ghcr.io/ublue-os/akmods:...` examples still point at **upstream's** registry. They
  were briefly rewritten to `ghcr.io/danathar/...`, which was wrong: nothing publishes `akmods` or
  `akmods-nvidia` under that namespace (both 404 as of 2026-07-30), so those refs pointed at images
  that do not exist, and the checked-in `cosign.pub` is upstream's key.
  Do not "fix" them back to the fork's namespace unless publishing is actually turned on.
- **Merge note:** conflicts on nearly every upstream README change. Keep the fork's framing, the
  badge row, the Hive and AI sections, the no-images callout and the pinning-section placement of the
  coreos-stable failure pointer (change 8); fold in upstream's substantive content.

### P4 — OpenSSF Scorecard workflow

- **Files:** `.github/workflows/scorecard.yml`, `.github/scripts/scorecard-summary.sh`
- **What:** upstream ships its own `scorecard.yml`; the fork adds the summary script and the steps
  that run it (~27 added lines). Runs Scorecard on push to `main`, weekly, and on branch-protection
  changes; uploads SARIF and writes a readable Markdown summary into the run.
- **Merge note:** upstream's edits to `scorecard.yml` are almost always Renovate digest bumps, which
  auto-merge next to the fork's added steps. Take upstream's pins, keep the summary steps.
  `scorecard-summary.sh` is fork-only and never conflicts.

### P5 — Agent tooling, CI checks and governance (ACMM)

- **Files:** new, fork-local: `AGENTS.md`, `CLAUDE.md`, `CONTRIBUTING.md`, `.editorconfig`,
  `.shellcheckrc`, `.coverage-thresholds.json`, `risk-config.json`, `stryker.config.mjs`,
  `.mutation-survivors.json` (the advisory mutation check), `.claude/` (settings, guard hook, the
  shell reader it imports, their tests, memory, skills, session summary), `.cursor/rules/`,
  `.github/copilot-instructions.md`,
  `.github/prompts/`, `.github/labeler.yml`, `.github/auto-qa-tuning.json`, `.github/rulesets/main.json`,
  `.github/scripts/check-upstream-sync.sh` (run by `policy-check`),
  `policies/`, `scripts/` (`*.mjs` plus `scripts/tests/`), `tests/` (bats unit, container e2e, fixtures),
  `docs/` (upstream has no `docs/`), and these workflows:
  `ci`, `coverage-gate`, `agent-tooling`, `policy-check`, `pr-metrics`, `claude`, `ai-fix`, `labeler`,
  `auto-qa`, `nightly-compliance`, `auto-issues`, `agent-audit`, `agent-signature`
  (`.github/workflows/<name>.yml`).
  One upstream-owned edit: `.gitignore` gains `.claude/settings.local.json`.
- **What:** the test suite, CI checks, policy-as-code and agent directions added to close the ACMM
  issues #7–#52 (PRs #53–#58). The required checks that guard `main` (ruleset `24902471`, see
  `docs/branch-protection.md`) come from these workflows. `tests/unit/` pins P1, P2, P4, P6, T1, T4 and T6, so
  an upstream merge that silently reverts one of them now fails CI instead of reaching
  `zfs-aurora-complex`. The `nightly-compliance` tracking issue is also opened or updated when a
  scheduled run has a check that ended `cancelled`, as a job stopped for running too long does (#367). `nightly-compliance`
  also runs on a push to `main` that changes a file it compares with another repository, so a merged sync
  clears the badge (#505).
- **Why:** the repository is worked by Hive agents; these files are their directions and the gates
  they cannot merge around.
- **Merge note:** all but `.gitignore` are new files upstream does not have, so a merge only
  conflicts if upstream adds a file with the same path (check `git diff --name-status upstream/main...HEAD`
  for `A` entries that became `M`). On `.gitignore`, keep both sides. Two traps:
  `just generate-workflows` runs `rm -f .github/workflows/build*.yml`, so never give a fork-local
  workflow a `build` prefix; and renaming a job in `ci.yml`, `coverage-gate.yml`, `agent-tooling.yml`
  or `policy-check.yml` blocks every merge until the ruleset is updated (procedure in
  `docs/branch-protection.md`). Adding a patch to this file without a `# covers:` bats test fails the
  `Coverage gate` check unless it is exempted in `.coverage-thresholds.json`. The same check fails
  when the bats test floor there is under 80% of the number of bats tests (#513).
- **Corpus:** `tests/fixtures/gate-refusal-corpus.json` stays byte-for-byte aligned with
  `atomic-image-builder`; its pinned hash and runner include rows with an
  outside-checkout working directory. The nightly compare also accepts any version
  `atomic-image-builder` committed in the last 7 days, because a change there lands here as a sync
  pull request some time later (owner decision, Danathar/atomic-image-builder#966). The copy is
  still never edited by hand.

### P6 — No nvidia targets and no OGC kernel flavors

- **Files:** `images.yaml` (build groups and `images:`), and through `just generate-workflows` the
  generated `.github/workflows/build-akmods-*.yml` (`build-akmods-ogc.yml` and
  `build-akmods-ogc-lts.yml` no longer exist).
- **What:** the `nvidia-lts` and `nvidia-open` targets, the `ogc` and `ogc-lts` kernel flavors, the
  `extra` target (only the OGC groups used it), and the anchors only they referenced are removed. What
  is left: `common` on `main` / `coreos-*`, and `zfs` on `coreos-*` / `longterm-6.18`.
  The `build_files/nvidia/`, `fetch-kernel.sh` OGC branch and `Justfile` nvidia/OGC logic stay
  untouched, so upstream merges of those files never conflict.
- **Why:** nothing here uses them. `zfs-aurora-complex` builds only `main.zfs`, which it injects itself
  (see P2). Their third-party package repos break often, and that kept upstream syncs red for reasons
  unrelated to this fork. In the #66 sync, negativo17's F45 `nvidia-580` repo had mismatched driver and
  kmod versions, and the Terra mirror served stale metadata for `akmod-openrazer` on `ogc-lts`.
- **Merge note:** upstream edits to these groups, or a new nvidia target or OGC flavor, conflict here or
  come back silently through a group upstream adds. Drop them again, then run `just generate-workflows`.
  Upstream hunks to `build-akmods-ogc*.yml` have nothing to land on here; skip them (the signing-key
  port in #259 did). `tests/unit/fork_patches.bats` (P6) fails if either one comes back.

### P7 — Renovate waits three days before taking a new GitHub Actions release

- **Files:** `renovate.json` (one `packageRules` entry), `tests/unit/fork_patches.bats` (P7).
- **What:** a package rule with `matchManagers: ["github-actions"]` and `minimumReleaseAge: "3 days"`.
  Renovate holds an action update PR until the release is three days old. Other managers, including the
  `images.yaml` custom manager for OpenZFS, are not affected.
- **Why:** patch and minor action updates with green CI merge without the owner (AGENTS.md "Owner's
  standing decisions"), so CI is the only thing between a new action release and `main`. Several fork
  workflows give actions a write token or secrets, and the build jobs that write the module signing key
  run only on `main`, so a bump PR's CI never exercises them. A compromised action release is usually
  found and pulled within days; the wait covers that window. The same rule the owner merged in
  `zfs-kinoite-complex`, `zfs-aurora-complex` and `aurora-zfs-simple` (#273).
- **Merge note:** upstream edits to `renovate.json` (new rules, presets) are taken as they are; keep this
  rule. If upstream adds its own `minimumReleaseAge`, keep the longer of the two for github-actions.

### P8 - Renovate runs on this fork

- **Files:** `renovate.json` (`forkProcessing`), `tests/unit/fork_patches.bats` (P8).
- **What:** one added top-level setting, `"forkProcessing": "enabled"`.
- **Why:** Renovate's hosted app normally skips a fork without it, so no update pull requests were opened
  here and the P7 wait had nothing to act on. `Danathar/arch-bootc` sets the same. Approved by the owner
  on #380. The setting does not install the app: Renovate also needs access to this repository, which
  only the owner can grant.
- **Merge note:** keep this line when taking upstream's `renovate.json` edits. Renovate may bump a file
  shared with upstream before upstream does, which can conflict at the next sync.

### P9 - Renovate tracks the pinned check tool versions

- **Files:** `renovate.json` (five `customManagers` entries, `ignorePaths`), `tests/unit/fork_patches.bats` (P9).
- **What:** regex managers for the shellcheck and actionlint versions in `ci.yml` and
  `nightly-compliance.yml`, the just and yq versions in `tests/install-tools.sh`, and the
  `@stryker-mutator/core` version in `agent-tooling.yml`. No workflow file changes.
- **Why:** these are plain strings that Renovate's built-in managers do not read, so nothing reported a
  newer release (#477).
- **Ignored paths:** `config:recommended` ignores `**/tests/**`, which hides `tests/install-tools.sh`
  from custom managers too. The top-level `ignorePaths` replaces the preset's list with the same entries
  minus that one. It does not follow later changes to the preset's list.
- **Checksums:** Renovate changes the version only. The shellcheck, actionlint, just and yq downloads are
  checked against a pinned SHA-256, so the required checks fail on the update until someone updates the
  hash in the same PR. The P9 test also requires `ci.yml` and `nightly-compliance.yml` to hold the same
  version and hash, because no pull request check runs the nightly downloads.
- **Merging:** `renovate.json` sets no automerge. Patch and minor updates with green CI still merge
  without the owner (AGENTS.md "Owner's standing decisions"). Stryker has no pinned checksum and its job
  is advisory, so green CI does not show that a new Stryker release works. The P7 wait does not cover
  these managers.
- **Merge note:** keep these entries when taking upstream's `renovate.json` edits. A change to how a pin
  is written must update its `matchStrings`; the P9 test fails otherwise.

---

## Temporary

### T1 — `zfs.main` block pinning the kernel-compatibility gate

- **Files:** `images.yaml` (`zfs.main`)
- **What:** an explicit `zfs.main` block setting `linux_experimental: false`. Upstream has no
  `zfs.main` key at all. (It also carried `minor_version: "2.4"` until 2026-10-24; upstream #618
  replaced the minor-version lookup with a full `version` pin, and `main` now takes
  `zfs.default.version`.)
- **Why it is not redundant:** the values are identical to `zfs.default`, so this is *behaviourally* a
  no-op — it exists to carry a warning at the point of temptation. `zfs-aurora-complex` injects its own
  `images.<ver>.main.zfs` target at build time and the `Justfile` reads `.zfs.main.linux_experimental`
  when building it, so this block is the knob a future maintainer would reach for when a `main` ZFS build
  goes red. The comment there explains why flipping it to `true` is the wrong fix.
- **Background:** it *was* `true` briefly (2026-07-26 → 2026-07-27). OpenZFS 2.4.3 refuses to configure
  against a kernel newer than 7.0, and `aurora-dx:latest` had moved to Fedora 44's 7.1.x kernel:

  ```
  configure: error:
      *** Cannot build against kernel version 7.1.4-202.fc44.x86_64.
      *** The maximum supported kernel version is 7.0.
  ```

  `--enable-linux-experimental` got past it, but the consumer then switched to `aurora-dx:stable`
  (kernel 7.0.12-201.fc44), inside the supported range, so the override was re-armed to `false`. The
  flag suppresses OpenZFS's own refusal to build against an unvalidated kernel; with it set, a future
  kernel bump past the ceiling silently produces an unvalidated module instead of failing loudly, and
  consumers that gate on that failure lose their upstream-compat signal.
- **Remove when:** never, unless upstream adds an equivalent. Set to `true` only as a deliberate,
  temporary, documented exception — not to turn a red build green.

### T2 — *(retired 2026-07-30)* ZFS akmod for the `main` kernel flavor

Between 2026-07-26 and 2026-07-30 this fork added a `zfs` target to `images.43.main` / `images.44.main`
(by merging in `*server-build-group-only-x86`) and configured it to publish as
`ghcr.io/danathar/akmods-zfs:main-43` and `:main-44`. It has been **reverted** — the build-matrix
entries are gone and `build-akmods-main.yml` is byte-identical to its pre-change state. `images.yaml`
is not fully byte-identical to the pre-target tree: the `zfs.main` block and the `org: danathar`
namespace change were both introduced in the same commit as this target, but they survive the revert
on their own merits (see T1 and P1) rather than as leftovers of it. No image was ever actually
published under this target — see operational state below.

Kept as a note rather than deleted because the idea recurs: `zfs-aurora-complex` builds the ZFS akmod
from this repo's *source* on every run, and publishing a prebuilt cache here looks like an obvious
saving. It was dropped because that consumer builds fine without it, and an unconsumed daily image is
pure cost. If you revisit it, the build itself is proven to work — see run 30206124460.

### T3 — *(retired 2026-10-24)* Hardened OpenZFS release discovery

This fork hardened upstream's unauthenticated `curl` against `api.github.com/repos/openzfs/zfs/releases`
in `build_files/zfs/build-kmod-zfs.sh`: a `Bearer` token from `GITHUB_TOKEN`/`GH_TOKEN`/
`/run/secrets/github_token`, `xtrace` off around token handling, a JSON-array check on the response, and
a loud failure when no `zfs-<minor>` release matched. The token reached the build through a `SECRETS`
array in the `Justfile` `build` and `test` recipes and a `--mount=type=secret,id=github_token` on the ZFS
step of `Containerfile.in`.

Its remove-when condition ("upstream adopts an authenticated or non-API release lookup") was met by
upstream #618 (merged here in the #198 sync): the script now takes a full `X.Y.Z` `ZFS_VERSION` from
`zfs.*.version` in `images.yaml` and makes no API call. The merge took upstream's script; the
`Justfile`/`Containerfile.in` secret plumbing, the `T3-*` rules in `policies/fork-patches.json`, its bats
tests (`zfs_release_discovery.bats`, `github_token_plumbing.bats`) and the live-API stage of
`tests/e2e/run.sh` were removed with it. Those two files now match upstream apart from P2.

### T4 — `python3-cffi` in the build environment

- **Files:** `build_files/prep/build-prep.sh` (`RPMS_TO_INSTALL`)
- **What:** one added package.
- **Why:** upstream lists `python-cffi` among the ZFS build tools it installs only for its own ZFS
  flavors, which leaves it out on `main`. See [ZFS build tools on the `main` flavor](#zfs-build-tools-on-the-main-flavor).
  (When this was added, nobody wrote down why. The likely user is the ZFS `pyzfs` bindings, which
  `configure` silently disables if `cffi` is absent.)
- **Remove when:** upstream installs `python-cffi` on the `main` flavor, or a full `main` ZFS build is
  shown to work without it. Do not drop it on the assumption it is dead weight.

### T5 — *(retired 2026-10-24)* `dnf install -y jq` inside the ZFS build step

`build_files/zfs/build-kmod-zfs.sh` installed `jq` to parse T3's release JSON, because upstream's
`build-prep.sh` only installs `jq` for its own ZFS flavors and `main` never got it. Since upstream #618
the script parses no JSON, so `main` no longer needs `jq` for a ZFS build. The `dnf install` went away
with upstream's script in the #198 sync; the T5 test, the T5 check in `tests/unit/zfs_flavor_deps.bats`
(`jq` is now `absent` there) and the T5 signal in `.github/workflows/auto-issues.yml` were removed.

### T6 — `git` in the build environment

- **Files:** `build_files/prep/build-prep.sh` (`RPMS_TO_INSTALL`)
- **What:** one added package, in the unconditional list.
- **Why:** upstream's `c30f343` applies the 2.4.3 compatibility patches with `git apply`, but
  `build-prep.sh` only installs `git` when `KERNEL_FLAVOR` matches `coreos|longterm`. Upstream
  never builds ZFS on the `main` flavor, so upstream never needs it there; this fork does, and the
  build died with `git: command not found` (exit 127) on the first run after the merge. Same root
  cause as T4 (and the retired T5); see [ZFS build tools on the `main` flavor](#zfs-build-tools-on-the-main-flavor).
- **Remove when:** upstream installs `git` for all flavors, stops using `git apply` (the patch block
  is guarded to ZFS 2.4.3 and disappears once 2.4.4 ships), or starts building ZFS on `main` itself.

### T7 - *(retired 2026-11-25)* OpenZFS signing keys pinned in the repository

The fork pinned the three OpenZFS release signing keys as an armored keyring
(`build_files/zfs/openzfs-release-keys.asc`) and imported them into a throwaway `GNUPGHOME` with
`no-auto-key-retrieve` and `disable-dirmngr`, failing unless the primary-key fingerprints matched a pinned
list, instead of fetching them from `keyserver.ubuntu.com` at build time. Upstream ublue-os/akmods#633
ships the same keyring, import and fingerprint check, and README section. The #331 sync took upstream's
`build-kmod-zfs.sh` (the only remaining delta was two comment lines), so the file now matches upstream.
The `T7-zfs-key-fingerprints` rule in `policies/fork-patches.json` and the T7 test in
`tests/unit/fork_patches.bats` stay as guards: they pass on upstream's script and fail if a keyserver
fetch comes back.

### T8 — `RPMFUSION_MIRROR` rewrite finds the repo files in either directory

- **Files:** `build_files/prep/build-prep.sh` (the `RPMFUSION_MIRROR` block)
- **What:** the two `sed` calls take every `rpmfusion-*.repo` file found under `/etc/yum.repos.d/` or
  `/usr/share/dnf5/repos.d/`, and the script exits 1 with a message if neither directory has one.
  Upstream only globs `/etc/yum.repos.d/`.
- **Why:** from Fedora 45 the `rpmfusion-*-release` packages install their `.repo` files under
  `/usr/share/dnf5/repos.d/`. The unmatched glob stayed literal, `sed` exited 2 and `set -euo pipefail`
  stopped the build, so the documented `RPMFUSION_MIRROR` option failed on 45 and later. CI never sets
  the variable, which is why nothing caught it. Fixed for #236.
- **Remove when:** upstream's `RPMFUSION_MIRROR` block looks in `/usr/share/dnf5/repos.d/` too.

### T9 — `just login` passes the registry token on stdin

- **Files:** `Justfile` (`login` recipe)
- **What:** `podman login {{ registry }} -u "$REGISTRY_ACTOR" -p "$REGISTRY_TOKEN"` became
  `printf '%s' "$REGISTRY_TOKEN" | podman login {{ registry }} -u "$REGISTRY_ACTOR" --password-stdin`.
- **Why:** with `-p` the shell expands the token into `podman`'s arguments, and any process on the build
  machine can read a running program's arguments from `/proc/<pid>/cmdline`. `printf` is a shell
  builtin, so the token is in no program's arguments. `zfs-aurora-complex` and `zfs-kinoite-complex`
  run this recipe from a checkout of this fork's `main`, so the fix reaches them without a change there.
  Fixed for #248 (part of Danathar/zfs-aurora-complex#283).
- **Merge note:** if upstream rewrites the recipe, keep `--password-stdin`. `policies/secret-argv.json`
  fails `policy-check` when a secret goes back on a command line in the `Justfile` or in any
  workflow's `run:` script, and `tests/unit/fork_patches.bats` (T9) checks what `podman` receives.
- **Remove when:** upstream's `login` recipe reads the token from stdin.

### T10 — *(retired 2026-11-12)* Non-signing half of upstream ublue-os/akmods#632, ported ahead of the signing half

The kernel cache check (`build_files/test/check-kernel-cache.sh` and its test) and the `:ro,z` kernel cache
mount in `build` and `test` were ported first (#258), without upstream's signing-mode/digest stamp in
`fetch-kernel`, the `actions/cache` keys in the reusable workflows, and the signing hunks of
`.gitignore`, `CHANGELOG.md` and `fetch-kernel.sh`. #259 ported the rest, so `fetch-kernel` now matches
upstream's. The three cache tests moved from `fork_patches.bats` to `tests/unit/signing_keys.bats`,
which also runs upstream's signing-helper tests.

### T11 — Empty `certs/private_key.priv` placeholder kept

- **Files:** `certs/private_key.priv`
- **What:** upstream's signing-key rework (ported in #259) deletes this 0-byte file together with the
  other old key files. The fork keeps it.
- **Why:** the owner's ruling on #255 named the `certs/` files the port may delete
  (`private_key_2.priv`, `public_key_2.der` and the `.test` keys), and this one is not on that list.
  Nothing reads it any more. The workflows write production keys to `certs/production/<id>.key`, and
  the build scripts take keys only from `certs/production/` or `certs/test/`.
  `policies/signing-keys.json` still requires it to stay 0 bytes.
- **Merge note:** the #331 sync (upstream ublue-os/akmods#632) deleted the file. The sync kept it, so
  that the merge changes no check: `policies/signing-keys.json` and the T11 test still expect it. It is
  now a fork delta against upstream (a 0-byte file).
- **Remove when:** the owner approves deleting it. Drop this entry, its test and the
  `policies/signing-keys.json` mention in the same PR.
  `tests/unit/fork_patches.bats` (T11) checks that it is empty and that no build script, workflow or
  `Justfile` recipe names it.

### T12 - *(retired 2026-11-25)* `nct6687d` and `zenergy` built in the `common` group, ported ahead of upstream #637

The fork moved both kmods from the `extra` group to `common` by hand before upstream merged
ublue-os/akmods#637. The #331 sync brought in #637 (and #642, which limits these sensor modules to OGC
kernels); `Containerfile.in`, `README.md` and the two `build_files/common/` scripts now match upstream.
The T12 test in `tests/unit/fork_patches.bats` stays and still passes on upstream's layout.

### T13 - Every workflow job sets `timeout-minutes`

- **Files:** `.github/workflows/reusable-build.yml`, `.github/workflows/reusable-cache-kernel.yml`,
  `.github/workflows/cleanup.yml`, `.github/workflows/codeql.yml`, `.github/workflows/policy-check.yml`,
  `.github/workflows/pr-metrics.yml`, `.github/workflows/scorecard.yml`,
  `workflow-templates/check-status.yaml.in` (and through
  `just generate-workflows` the `check-*` jobs in `.github/workflows/build-akmods-*.yml`),
  `tests/unit/workflow_timeouts.bats`
- **What:** one `timeout-minutes` line per job that runs steps (5 for policy and check jobs, 90 for the
  build and kernel cache jobs, 30 for manifest, 20 for verification, 15 for housekeeping).
- **Why:** without a limit a hung job holds a runner for GitHub's default of 360 minutes (#304).
- **Merge note:** a one-line addition under each job's `runs-on:`. Keep ours; if upstream adds its own
  value, prefer upstream's.
- **Remove when:** upstream sets `timeout-minutes` on all of these jobs. Delete this entry and the test then.

### ZFS build tools on the `main` flavor

Not a patch: the shared root cause of T4 and T6 (and the retired T5), written down so the next instance is caught at the
upstream merge rather than in `zfs-aurora-complex`'s build.

Upstream's `build_files/prep/build-prep.sh` installs the tools a ZFS build needs (`autoconf`,
`automake`, `dkms`, `git`, `jq`, `libtool`, `ncompress`, `python-cffi`) only inside
`if [[ "${KERNEL_FLAVOR}" =~ "coreos" ]] || [[ "${KERNEL_FLAVOR}" =~ "longterm" ]]`, the flavors upstream builds ZFS
on. This fork also builds ZFS on `main` (the target `zfs-aurora-complex` injects, see P2), which never
enters that block. `main` gets `python-cffi` (T4) and `git` (T6) from patches. It does not install the
other six (`jq` came from T5 until the ZFS script stopped parsing JSON), and its ZFS builds succeed
without them.

This fork's workflows build no images, so when upstream adds a tool to that list nothing here fails;
T6 was found as `git: command not found` in a consumer build. `tests/unit/zfs_flavor_deps.bats` now
fails when the list changes, or when `main` starts entering the block. When it fails during an
upstream merge, decide for each new package whether `main` needs it. If it does, add a T patch. Then
update the test's reviewed list and the list above. If upstream starts installing these tools on
`main`, T4 and T6 can go.

---

## Related

- Sync and pin process: [`docs/akmods-fork-maintenance.md`](https://github.com/Danathar/zfs-aurora-complex/blob/main/docs/akmods-fork-maintenance.md) in `zfs-aurora-complex`.
- Consuming repo's akmods config: `ci/defaults.json` and `ci_tools/akmods_configure_zfs_target.py` in `zfs-aurora-complex`.

## Operational state (not a patch, but easy to lose)

### This fork's own workflows build and publish nothing

As of 2026-07-30, **all `Build * akmods` workflows and `Cleanup Old Images` are
`disabled_manually`**, so nothing is built or pushed by any workflow *in this repository*.

That is not the same as `ghcr.io/danathar` being empty, which this section previously claimed. The
fork is consumed as *source* by `zfs-aurora-complex`, which clones it, rewrites the `main.zfs` target
(P2), and then runs **this repo's own `just push`**. The `Justfile`'s push path is therefore exercised
regularly against a real registry; it is just driven from outside this repository. Do not read "the
workflows are disabled" as "the publish code is dead" — that reading is what makes P1 look like
removable dead weight during a merge.

The consumers also choose the kernel. Before `just build`, each writes the kernel release of its base image to
`cache.json` under `AKMODS_BUILDDIR` (`ci_tools/akmods_build_and_publish.py`). `just cache-kernel-version` deletes
a record that its `valid()` filter refuses, looks up Fedora's current kernel instead, and exits 0.

Before merging a change that makes `valid()` require a new field, have both consumers write that field. Do not extend
`kernel_floor` / `kernel_pin` to `main`: no order is safe. `valid()` requires both to be empty for `main` today, so a
consumer that writes either one before the merge has its record discarded, and after the merge a record without it is.
`tests/unit/consumer_kernel_record.bats` checks its own copy of the consumers' record and never reads their
repositories. Update that copy only after both consumers write the new field; a passing test does not show that they do.

`Build MAIN akmods` was briefly enabled (2026-07-26 → 2026-07-30) while testing the retired T2 target,
then switched back off. This state lives in GitHub repository settings, not in any file here, so `git
log` will never show it changing — which is exactly why it is written down.

### Production builds cannot succeed without the signing secrets

No repository secrets and no `ksign` environment are configured, and the owner's ruling on #255 says
none are to be created for now. Since #259 the build workflows pick the key set from the trigger:

- **`pull_request`**, and any run on a branch other than `main`: `KSIGN_MODE=test`. The build signs with
  the committed test keys in `certs/test/` and publishes nothing. Local `just` runs and the
  `zfs-aurora-complex` / `zfs-kinoite-complex` builds use the same default.
- **`push`, `schedule` or `workflow_dispatch` on `main`**: `KSIGN_MODE=production`. The job runs in the
  `ksign` environment, and `Retrieve Signing Keys` (`just write-signing-keys`) stops the run with
  `Missing signing secret: KSIGN_20240711`. Production never falls back to the test keys.

The older failure, where an empty `KERNEL_PRIVKEY` was written as a 1-byte key and `fetch-kernel` died
with a PEM decode error (runs 30318357041, 30412211886, 30503677867), can no longer happen. A green PR
check still does **not** predict a green production run.

Before enabling any `Build *` workflow, set up signing as the README's "Kernel and module signing keys"
section describes, with a key this fork owns: `just generate-signing-key` writes a certificate whose
subject names Universal Blue, so change that first. GitHub creates an environment the first time a job
names it, so create `ksign` yourself, limited to `main`, before that first run; otherwise it is created
with no branch restriction. The build workflows now publish on push to `main` instead of from the merge
queue, so drop the merge-queue rule from branch protection too. `SIGNING_SECRET` is absent as well, so
pushed images would not be cosign-signed.

Note the 2026-07-05 disabling had a *different* cause — a transient `kojipkgs` truncation
(`curl (18) end of response with ... bytes missing`), a flake rather than a config fault.
