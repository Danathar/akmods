#!/usr/bin/env bats
# Pins the load-bearing differences between this fork and ublue-os/akmods
# (see FORK-PATCHES.md). If an upstream merge reverts one of them, the matching
# test fails. Each test carries a `# covers: <patch id>` tag that
# scripts/coverage-gate.mjs reads, so every testable patch must be listed.

load helpers

setup() {
    require_tools yq jq
    require_tools "${JUST_BIN}"
    make_scratch_repo
}

# covers: P1
@test "P1: akmods-base anchor publishes into org danathar" {
    run yq '.akmods-base.org' "${REPO_ROOT}/images.yaml"
    [ "${status}" -eq 0 ]
    [ "${output}" = "danathar" ]
}

# covers: P1
@test "P1: no image resolves to the upstream ublue-os org" {
    run yq -r '[explode(.).images.*.*.* | select(tag == "!!map") | .org] | unique | join(",")' "${REPO_ROOT}/images.yaml"
    [ "${status}" -eq 0 ]
    [ "${output}" = "danathar" ]
}

# covers: P2
@test "P2: akmods_name resolves from images.yaml .name for the default target" {
    run just_eval akmods_name
    [ "${status}" -eq 0 ]
    [ "${output}" = "akmods" ]
}

# covers: P2
@test "P2: akmods_name follows an images.yaml .name edit (zfs-aurora-complex's rewrite path)" {
    yq -i '.images."44".main.common.name = "zfs-aurora-complex-akmods"' "${WORK}/images.yaml"
    run just_eval akmods_name
    [ "${status}" -eq 0 ]
    [ "${output}" = "zfs-aurora-complex-akmods" ]
}

# covers: P2
@test "P2: akmods_name is not derived from the target name" {
    export AKMODS_KERNEL=coreos-stable AKMODS_TARGET=zfs
    run just_eval akmods_name
    [ "${status}" -eq 0 ]
    [ "${output}" = "$(yq '.images."44"."coreos-stable".zfs.name' "${WORK}/images.yaml")" ]
    yq -i '.images."44"."coreos-stable".zfs.name = "renamed-by-config"' "${WORK}/images.yaml"
    run just_eval akmods_name
    [ "${output}" = "renamed-by-config" ]
}

# covers: P2
@test "P2: AKMODS_IMAGE_NAME overrides the images.yaml name" {
    export AKMODS_IMAGE_NAME=override-from-env
    run just_eval akmods_name
    [ "${status}" -eq 0 ]
    [ "${output}" = "override-from-env" ]
}

# covers: P2
@test "P2: Justfile still reads .name and honours AKMODS_IMAGE_NAME in source" {
    run grep -F "akmods_name := env('AKMODS_IMAGE_NAME'," "${REPO_ROOT}/Justfile"
    [ "${status}" -eq 0 ]
    [[ "${output}" == *'.name'* ]]
}

# covers: P2
@test "P2: the published image path is registry/org/name from images.yaml" {
    run just_eval registry
    [ "${status}" -eq 0 ]
    [ "${output}" = "ghcr.io" ]
    run just_eval _org
    [ "${output}" = "danathar" ]
}

# covers: T1
@test "T1: zfs.main.linux_experimental is exactly false" {
    run yq '.zfs.main.linux_experimental' "${REPO_ROOT}/images.yaml"
    [ "${status}" -eq 0 ]
    [ "${output}" = "false" ]
}

# covers: T1
@test "T1: no zfs block enables linux_experimental" {
    run yq '[.zfs.* | .linux_experimental] | map(select(. == true)) | length' "${REPO_ROOT}/images.yaml"
    [ "${status}" -eq 0 ]
    [ "${output}" = "0" ]
}

# covers: T1
@test "T1: main flavor builds pass no --enable-linux-experimental" {
    export AKMODS_KERNEL=main
    run just_eval zfs_configure_args
    [ "${status}" -eq 0 ]
    [ -z "${output}" ]
}

# covers: T6
@test "T6: git is in the unconditional RPMS_TO_INSTALL block" {
    run awk '/^RPMS_TO_INSTALL\+=\($/{f=1;next} f&&/^\)$/{exit} f{print $1}' "${REPO_ROOT}/build_files/prep/build-prep.sh"
    [ "${status}" -eq 0 ]
    [[ "${output}" == *$'\ngit'* || "${output}" == git* ]]
}

# covers: T4
@test "T4: python3-cffi is in the unconditional RPMS_TO_INSTALL block" {
    run awk '/^RPMS_TO_INSTALL\+=\($/{f=1;next} f&&/^\)$/{exit} f{print $1}' "${REPO_ROOT}/build_files/prep/build-prep.sh"
    [ "${status}" -eq 0 ]
    [[ "${output}" == *python3-cffi* ]]
}

# covers: T7
@test "T7: OpenZFS signing keys are imported from the pinned repo file, never fetched from a keyserver" {
    [ -f "${REPO_ROOT}/build_files/zfs/openzfs-release-keys.asc" ]
    run grep -cF -- 'gpg --batch --import /tmp/openzfs-release-keys.asc' "${REPO_ROOT}/build_files/zfs/build-kmod-zfs.sh"
    [ "${status}" -eq 0 ]
    [ "${output}" -eq 1 ]
    run grep -E -- '--recv(-keys)?' "${REPO_ROOT}/build_files/zfs/build-kmod-zfs.sh"
    [ "${status}" -eq 1 ]
}

# covers: P4
@test "P4: scorecard workflow and summary script exist" {
    [ -f "${REPO_ROOT}/.github/workflows/scorecard.yml" ]
    [ -f "${REPO_ROOT}/.github/scripts/scorecard-summary.sh" ]
}

# covers: P6
@test "P6: images.yaml defines no nvidia targets and no ogc kernel flavors" {
    run yq -r '[explode(.).images.*.* | keys | .[]] | unique | join(",")' "${REPO_ROOT}/images.yaml"
    [ "${status}" -eq 0 ]
    [[ "${output}" != *nvidia* ]]
    run yq -r '[.images.* | keys | .[]] | unique | join(",")' "${REPO_ROOT}/images.yaml"
    [ "${status}" -eq 0 ]
    [[ "${output}" != *ogc* ]]
}

# Runs build-prep.sh's RPMFUSION_MIRROR block against a scratch root, with the
# absolute paths it names redirected into ${BATS_TEST_TMPDIR}/root.
run_mirror_block() {
    local block
    block="$(awk '/^if \[\[ -n "\$\{RPMFUSION_MIRROR\}"/{f=1} f{print} f&&/^fi$/{exit}' "${REPO_ROOT}/build_files/prep/build-prep.sh")"
    [ -n "${block}" ]
    block="${block//\/etc\//${BATS_TEST_TMPDIR}/root/etc/}"
    block="${block//\/usr\/share\//${BATS_TEST_TMPDIR}/root/usr/share/}"
    RPMFUSION_MIRROR="https://mirror.example/rpmfusion" run bash -euo pipefail -c "${block}"
}

# covers: T8
@test "T8: RPMFUSION_MIRROR rewrites repo files under /usr/share/dnf5/repos.d (Fedora 45+)" {
    local dir="${BATS_TEST_TMPDIR}/root/usr/share/dnf5/repos.d"
    mkdir -p "${dir}" "${BATS_TEST_TMPDIR}/root/etc"
    touch "${BATS_TEST_TMPDIR}/root/etc/fedora-release"
    printf 'metalink=https://m\n#baseurl=http://download1.rpmfusion.org/free\n' > "${dir}/rpmfusion-free.repo"
    run_mirror_block
    [ "${status}" -eq 0 ]
    run cat "${dir}/rpmfusion-free.repo"
    [[ "${output}" == *'#metalink=https://m'* ]]
    [[ "${output}" == *'baseurl=https://mirror.example/rpmfusion/free'* ]]
}

# covers: T8
@test "T8: RPMFUSION_MIRROR still rewrites repo files under /etc/yum.repos.d (Fedora 43, 44)" {
    local dir="${BATS_TEST_TMPDIR}/root/etc/yum.repos.d"
    mkdir -p "${dir}"
    touch "${BATS_TEST_TMPDIR}/root/etc/fedora-release"
    printf 'metalink=https://m\n#baseurl=http://download1.rpmfusion.org/free\n' > "${dir}/rpmfusion-free.repo"
    run_mirror_block
    [ "${status}" -eq 0 ]
    run cat "${dir}/rpmfusion-free.repo"
    [[ "${output}" == *'baseurl=https://mirror.example/rpmfusion/free'* ]]
}

# covers: T8
@test "T8: RPMFUSION_MIRROR fails with a clear message when no repo file exists" {
    mkdir -p "${BATS_TEST_TMPDIR}/root/etc"
    touch "${BATS_TEST_TMPDIR}/root/etc/fedora-release"
    run_mirror_block
    [ "${status}" -eq 1 ]
    [[ "${output}" == *'No rpmfusion repo files found'* ]]
}

# covers: T9
@test "T9: just login hands the registry token to podman on stdin, never in its arguments" {
    local log="${BATS_TEST_TMPDIR}/podman"
    # Replace the stub with one that records what podman would have received.
    cat >"${BATS_TEST_TMPDIR}/stubs/podman" <<STUB
#!/bin/sh
printf '%s\n' "\$*" >"${log}.argv"
cat >"${log}.stdin"
STUB
    cd "${WORK}" || return 1
    REGISTRY_ACTOR=fork-bot REGISTRY_TOKEN=not-a-real-token run "${JUST_BIN}" login
    [ "${status}" -eq 0 ]
    run cat "${log}.argv"
    [[ "${output}" == 'login '*' -u fork-bot --password-stdin' ]]
    [[ "${output}" != *not-a-real-token* ]]
    run cat "${log}.stdin"
    [ "${output}" = "not-a-real-token" ]
}

# covers: T11
@test "T11: certs/private_key.priv stays an empty placeholder that nothing reads" {
    [ -f "${REPO_ROOT}/certs/private_key.priv" ]
    [ ! -s "${REPO_ROOT}/certs/private_key.priv" ]
    run grep -rlF 'certs/private_key.priv' "${REPO_ROOT}/Justfile" "${REPO_ROOT}/Containerfile.in" \
        "${REPO_ROOT}/fetch-kernel.sh" "${REPO_ROOT}/build_files" "${REPO_ROOT}/.github/workflows" \
        "${REPO_ROOT}/workflow-templates"
    [ "${status}" -eq 1 ]
    [ -z "${output}" ]
}

# covers: T12
@test "T12: nct6687d and zenergy build in the common group, not extra" {
    local k
    for k in nct6687d zenergy; do
        [ -f "${REPO_ROOT}/build_files/common/build-kmod-${k}.sh" ]
        [ ! -e "${REPO_ROOT}/build_files/extra/build-kmod-${k}.sh" ]
        run grep -F "/var/cache/rpms/common" "${REPO_ROOT}/build_files/common/build-kmod-${k}.sh"
        [ "${status}" -eq 0 ]
        run grep -F "/var/cache/rpms/extra" "${REPO_ROOT}/build_files/common/build-kmod-${k}.sh"
        [ "${status}" -eq 1 ]
        # Run bare in the common step: no "|| echo SKIPPED" fallback.
        run grep -xF "/tmp/build-kmod-${k}.sh" "${REPO_ROOT}/Containerfile.in"
        [ "${status}" -eq 0 ]
        run grep -F "build-kmod-${k}.sh ||" "${REPO_ROOT}/Containerfile.in"
        [ "${status}" -eq 1 ]
        run grep -F "| common (ogc and ogc-lts only) | [${k}]" "${REPO_ROOT}/README.md"
        [ "${status}" -eq 0 ]
        run grep -F "| extra | [${k}]" "${REPO_ROOT}/README.md"
        [ "${status}" -eq 1 ]
    done
}

# covers: P7
@test "P7: Renovate waits three days before a new GitHub Actions release, for github-actions only" {
    run jq -r '[.packageRules[] | select(.minimumReleaseAge != null)
        | "\(.matchManagers | tojson)=\(.minimumReleaseAge)"] | join(";")' "${REPO_ROOT}/renovate.json"
    [ "${status}" -eq 0 ]
    [ "${output}" = '["github-actions"]=3 days' ]
    # A top-level wait would also hold back the images.yaml (OpenZFS) manager.
    run jq -e 'has("minimumReleaseAge") | not' "${REPO_ROOT}/renovate.json"
    [ "${status}" -eq 0 ]
}

# covers: P8
@test "P8: Renovate is enabled for this fork" {
    run jq -r '.forkProcessing' "${REPO_ROOT}/renovate.json"
    [ "${status}" -eq 0 ]
    [ "${output}" = "enabled" ]
}

# Prints what the Renovate custom manager for dependency $1 captures as
# currentValue in file $2, one line per match. Fails unless exactly one manager
# names the dependency, its managerFilePatterns cover the file and no
# ignorePaths entry does (Renovate drops ignored files before matching).
renovate_capture() {
    jq -rn --arg dep "$1" --arg file "$2" --rawfile text "${REPO_ROOT}/$2" \
        --slurpfile config "${REPO_ROOT}/renovate.json" '
        def glob_re: gsub("[.]"; "[.]") | gsub("[*][*]/"; "<dirs>") | gsub("/[*][*]"; "<tree>")
            | gsub("[*]"; "[^/]*") | gsub("<dirs>"; "(.*/)?") | gsub("<tree>"; "(/.*)?")
            | "^" + . + "$";
        # Unset means the list from config:recommended applies, which ignores tests/.
        if ($config[0] | has("ignorePaths") | not) then error("renovate.json sets no ignorePaths")
        elif any($config[0].ignorePaths[]; glob_re as $g | $file | test($g))
        then error("ignorePaths covers \($file)")
        else . end
        | [$config[0].customManagers[] | select(.depNameTemplate == $dep)] as $m
        | if ($m | length) != 1 then error("\($m | length) managers for \($dep)")
          elif ([$m[0].managerFilePatterns[] | .[1:-1] as $re | select($file | test($re))] | length) == 0
          then error("\($dep) does not cover \($file)")
          else $m[0].matchStrings[] as $re | $text | match($re; "g")
              | .captures[] | select(.name == "currentValue") | .string
          end'
}

# covers: P9
@test "P9: each tool pin manager captures the current pin in the real files" {
    local dep file name expected rows=0
    while read -r dep file name; do
        # Read the pin without the manager's regex, so a version bump needs no edit here.
        if [ "${name}" = "@stryker-mutator/core@" ]; then
            expected="$(sed -n "s|.*${name}\([^ ]*\).*|\1|p" "${REPO_ROOT}/${file}")"
        else
            expected="$(awk -v name="${name}" '$1 ~ "^" name "[:=]" { sub("^[^:=]*[:=]", ""); gsub(/[" ]/, ""); print }' "${REPO_ROOT}/${file}")"
        fi
        [[ "${expected}" =~ ^v?[0-9]+\.[0-9]+\.[0-9]+$ ]]
        run renovate_capture "${dep}" "${file}"
        [ "${status}" -eq 0 ]
        [ "${output}" = "${expected}" ]
        rows=$((rows + 1))
    done <<'PINS'
koalaman/shellcheck .github/workflows/ci.yml SHELLCHECK_VERSION
koalaman/shellcheck .github/workflows/nightly-compliance.yml SHELLCHECK_VERSION
rhysd/actionlint .github/workflows/ci.yml ACTIONLINT_VERSION
rhysd/actionlint .github/workflows/nightly-compliance.yml ACTIONLINT_VERSION
casey/just tests/install-tools.sh JUST_VERSION
mikefarah/yq tests/install-tools.sh YQ_VERSION
@stryker-mutator/core .github/workflows/agent-tooling.yml @stryker-mutator/core@
PINS
    [ "${rows}" -eq 7 ]
}

# covers: P9
@test "P9: ci.yml and nightly-compliance.yml pin the same lint tools and checksums" {
    # Only ci.yml downloads them on a pull request, so a stale nightly hash would merge unseen.
    local file pins=()
    for file in ci nightly-compliance; do
        run yq -r '[.jobs[].steps[] | select(has("env")) | .env | to_entries | .[]
            | select(.key | test("^(SHELLCHECK|ACTIONLINT)_(VERSION|SHA256)$"))
            | .key + "=" + .value] | sort | .[]' "${REPO_ROOT}/.github/workflows/${file}.yml"
        [ "${status}" -eq 0 ]
        [ "${#lines[@]}" -eq 4 ]
        pins+=("${output}")
    done
    [ "${pins[0]}" = "${pins[1]}" ]
}

# covers: P9
@test "P9: renovate.json turns on no automerge" {
    run grep -ci automerge "${REPO_ROOT}/renovate.json"
    [ "${output}" = "0" ]
}
