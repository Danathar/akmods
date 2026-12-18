#!/usr/bin/env bats
# shellcheck disable=SC2016 # single-quoted strings are literal Justfile text to match
# The CoreOS kernel floor (coreos_kernel_floor) keeps coreos builds on a kernel
# with the CVE fixes. A regression in the floor/pin logic would either ship a
# kernel below the floor or fail every coreos build. These tests extract the
# floor/pin block from coreos_kernel() and the cache validity filter from
# cache-kernel-version, and run them with stubbed inputs.
# Read-only against the checkout.

load helpers

# run_floor <detected coreos_linux> <floor> <pin>
# Runs the floor/pin block of coreos_kernel() with the Justfile placeholders
# substituted. Prints the resulting coreos_linux on stdout; messages go to stderr.
run_floor() {
    local script="${BATS_TEST_TMPDIR}/floor.sh"
    {
        printf 'set -euo pipefail\n'
        printf 'coreos_linux=%q\nfloor_block() {\n' "$1"
        awk '
            /^        local floor_version=/ { f = 1 }
            f && /^    }$/ { exit }
            f { print }
        ' "${REPO_ROOT}/Justfile" |
            sed -e "s|{{ kernel_floor }}|$2|" -e "s|{{ kernel_pin }}|$3|"
        printf '}\nfloor_block\necho "RESULT=${coreos_linux}"\n'
    } >"${script}"
    run bash "${script}"
}

# run_valid <cache json> <floor> <pin>
# Runs the jq filter from valid() in cache-kernel-version against a cache file.
run_valid() {
    require_tools jq
    local script="${BATS_TEST_TMPDIR}/valid.sh"
    printf '%s' "$1" >"${BATS_TEST_TMPDIR}/cache.json"
    {
        printf 'set -euo pipefail\n'
        awk '
            /^    valid\(\) \{$/ { f = 1 }
            f { print }
            f && /^    }$/ { exit }
        ' "${REPO_ROOT}/Justfile" |
            sed -e 's|{{ kernel_flavor }}|coreos-stable|' \
                -e 's|{{ KCPATH }}|/kc|' \
                -e "s|{{ kernel_floor }}|$2|" \
                -e "s|{{ kernel_pin }}|$3|"
        printf 'valid "%s"\n' "${BATS_TEST_TMPDIR}/cache.json"
    } >"${script}"
    run bash "${script}"
}

CACHE_BASE='"kernel_flavor":"coreos-stable","kernel_release":"7.3.9-200.fc44.x86_64","kernel_name":"kernel","kernel_major_minor_patch":"7.3.9","KCPATH":"/kc","KCWD":"/w"'

@test "floor block is found in the Justfile" {
    run_floor '7.3.9-200.fc44.x86_64' '7.3.9' ''
    [ "${status}" -eq 0 ]
    [[ "${output}" == *'RESULT='* ]]
}

@test "kernel below the floor is raised, keeping the fedora release suffix" {
    run_floor '7.3.5-200.fc44.x86_64' '7.3.9' ''
    [ "${status}" -eq 0 ]
    [[ "${output}" == *'applying floor'* ]]
    [[ "${output}" == *'RESULT=7.3.9-200.fc44.x86_64' ]]
}

@test "kernel at the floor is left alone" {
    run_floor '7.3.9-200.fc44.x86_64' '7.3.9' ''
    [ "${status}" -eq 0 ]
    [[ "${output}" != *'applying floor'* ]]
    [[ "${output}" == *'RESULT=7.3.9-200.fc44.x86_64' ]]
}

@test "kernel above the floor is left alone" {
    run_floor '7.3.12-200.fc44.x86_64' '7.3.9' ''
    [ "${status}" -eq 0 ]
    [[ "${output}" == *'RESULT=7.3.12-200.fc44.x86_64' ]]
}

@test "version compare is numeric, not lexical (7.3.10 is above 7.3.9)" {
    run_floor '7.3.10-200.fc44.x86_64' '7.3.9' ''
    [ "${status}" -eq 0 ]
    [[ "${output}" != *'applying floor'* ]]
    [[ "${output}" == *'RESULT=7.3.10-200.fc44.x86_64' ]]
}

@test "kernel below the floor in a different series fails" {
    run_floor '7.2.14-200.fc44.x86_64' '7.3.9' ''
    [ "${status}" -eq 1 ]
    [[ "${output}" == *'are in different series'* ]]
}

@test "empty floor disables the check" {
    run_floor '7.2.14-200.fc44.x86_64' '' ''
    [ "${status}" -eq 0 ]
    [[ "${output}" == *'RESULT=7.2.14-200.fc44.x86_64' ]]
}

@test "stable pin below the floor fails" {
    run_floor '7.3.12-200.fc44.x86_64' '7.3.9' '7.3.5'
    [ "${status}" -eq 1 ]
    [[ "${output}" == *'pin 7.3.5 is below floor 7.3.9'* ]]
}

@test "stable pin equal to the floor caps newer kernels at the floor" {
    run_floor '7.3.12-200.fc44.x86_64' '7.3.9' '7.3.9'
    [ "${status}" -eq 0 ]
    [[ "${output}" == *'RESULT=7.3.9-200.fc44.x86_64' ]]
}

@test "kernel below the floor is raised to the floor before a higher pin applies" {
    run_floor '7.3.5-200.fc44.x86_64' '7.3.9' '7.3.11'
    [ "${status}" -eq 0 ]
    [[ "${output}" == *'RESULT=7.3.9-200.fc44.x86_64' ]]
}

@test "cache is valid when floor and pin match" {
    run_valid "{${CACHE_BASE},\"kernel_floor\":\"7.3.9\"}" '7.3.9' ''
    [ "${status}" -eq 0 ]
}

@test "cache is invalid when the floor changed" {
    run_valid "{${CACHE_BASE},\"kernel_floor\":\"7.3.5\"}" '7.3.9' ''
    [ "${status}" -ne 0 ]
}

@test "cache written before the floor existed is invalid once a floor is set" {
    run_valid "{${CACHE_BASE}}" '7.3.9' ''
    [ "${status}" -ne 0 ]
}

@test "cache is invalid when the pin changed" {
    run_valid "{${CACHE_BASE},\"kernel_floor\":\"7.3.9\",\"kernel_pin\":\"7.3.9\"}" '7.3.9' ''
    [ "${status}" -ne 0 ]
}

@test "cache without floor or pin is valid when both are empty" {
    run_valid "{${CACHE_BASE}}" '' ''
    [ "${status}" -eq 0 ]
}
