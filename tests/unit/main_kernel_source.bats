#!/usr/bin/env bats
# shellcheck disable=SC2016 # single-quoted strings are literal Justfile text to match
# The `main` kernel flavor reads its kernel version from the `ostree.linux`
# label of the Fedora bootc image. Upstream moved off the deprecated
# `fedora-ostree-desktops/base-atomic` image (ublue-os/akmods#665); a merge that
# restores it would leave `get-kernel-version` reading a stale image.
# Read-only against the checkout.

load helpers

# Prints the `"main")` arm of get-kernel-version, up to its `;;`.
main_arm() {
    awk '
        /^        "main"\)$/ { f = 1; next }
        f && /^            ;;$/ { exit }
        f { print }
    ' "${REPO_ROOT}/Justfile"
}

@test "main kernel flavor reads the version from the fedora-bootc image" {
    run main_arm
    [ "${status}" -eq 0 ]
    [[ "${output}" == *'skopeo inspect docker://quay.io/fedora/fedora-bootc:{{ version }}'* ]]
    [[ "${output}" == *'ostree.linux'* ]]
}

@test "main kernel flavor no longer reads the deprecated base-atomic image" {
    run main_arm
    [ "${status}" -eq 0 ]
    [ -n "${output}" ]
    [[ "${output}" != *'base-atomic'* ]]
    [[ "${output}" != *'fedora-ostree-desktops'* ]]
}
