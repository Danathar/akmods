#!/usr/bin/env bats
# xpadneo builds from Terra (ublue-os/akmods#671). negativo17 folded its xpadneo
# common package into xpad-kmod-common, which ships the same
# /usr/lib/modprobe.d/xone.conf as the COPR xone-kmod-common installed by the
# next step, so the common image build fails on a file conflict
# (ublue-os/akmods#670). Static checks: the script only runs inside a build.

load helpers

SCRIPT="${REPO_ROOT}/build_files/common/build-kmod-xpadneo.sh"

@test "xpadneo: builds from the Terra repo, not negativo17" {
    run grep -F 'SOURCES/terra.repo /etc/yum.repos.d/' "${SCRIPT}"
    [ "${status}" -eq 0 ]
    run grep -F 'negativo17' "${SCRIPT}"
    [ "${status}" -eq 1 ]
}

@test "xpadneo: the akmod glob matches the stable package and not the nightly one" {
    local glob
    glob="$(sed -nE 's|^[[:space:]]*(akmod-xpadneo-[^"]*)\.fc.*|\1|p' "${SCRIPT}")"
    [ -n "${glob}" ]
    # shellcheck disable=SC2053 # the right side is meant to be a glob
    [[ "akmod-xpadneo-0.10.6-1" == ${glob} ]]
    # shellcheck disable=SC2053
    [[ "akmod-xpadneo-nightly-0.10.6-1" != ${glob} ]]
}
