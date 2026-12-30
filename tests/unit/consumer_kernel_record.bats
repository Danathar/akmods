#!/usr/bin/env bats
# zfs-aurora-complex and zfs-kinoite-complex choose the kernel themselves (the
# one in their base image) and write it to cache.json before they run
# `just build` from a checkout of this repo (ci_tools/akmods_build_and_publish.py
# in each). `cache-kernel-version` deletes a record it finds invalid and looks up
# Fedora's current kernel instead, and still exits 0. A new rule in valid(), or a
# kernel floor extended to `main`, would therefore build modules for another
# kernel, and the consumer's own check runs only after its push.
# podman and skopeo are stubs; nothing here reaches the network.

load helpers

setup() {
    require_tools yq jq
    require_tools "${JUST_BIN}"
    make_scratch_repo
    # Any kernel lookup fails, so only a kept record can pass.
    printf '#!/bin/sh\necho "stub skopeo invoked: $*" >&2\nexit 99\n' >"${BATS_TEST_TMPDIR}/stubs/skopeo"
    chmod +x "${BATS_TEST_TMPDIR}/stubs/skopeo"
    unset KCPATH GITHUB_OUTPUT
    export AKMODS_KERNEL=main AKMODS_TARGET=zfs
}

# write_record <fedora version> <kernel flavor in the record>
# Adds the main.zfs target and writes the seven fields the consumers write.
write_record() {
    export AKMODS_VERSION="$1"
    local kcwd="${AKMODS_BUILDDIR}/main-$1/KCWD"
    RELEASE="7.3.4-200.fc$1.x86_64"
    RECORD="${kcwd}/rpms/cache.json"
    V="$1" yq -i '.images[env(V)].main.zfs *= {"org": "danathar", "registry": "ghcr.io", "repo": "akmods",
        "transport": "docker://", "name": "consumer-akmods", "description": "x", "architecture": ["x86_64"]}' \
        "${WORK}/images.yaml"
    mkdir -p "${kcwd}/rpms"
    jq -n --arg flavor "$2" --arg release "${RELEASE}" --arg kcwd "${kcwd}" '{
        kernel_build_tag: "", kernel_flavor: $flavor, kernel_major_minor_patch: "7.3.4",
        kernel_release: $release, kernel_name: "kernel", KCWD: $kcwd, KCPATH: ($kcwd + "/rpms")
    }' >"${RECORD}"
}

@test "the kernel record a consumer writes for main is kept unchanged" {
    local versions version before count=0
    versions="$(yq -r '.images | to_entries | .[] | select(.value | has("main")) | .key' "${WORK}/images.yaml")"
    for version in ${versions}; do
        write_record "${version}" main
        before="$(cat "${RECORD}")"
        cd "${WORK}" || return 1
        run "${JUST_BIN}" cache-kernel-version
        [ "${status}" -eq 0 ] || { echo "${version}: ${output}" >&2; return 1; }
        [ "$(cat "${RECORD}")" = "${before}" ]
        count=$((count + 1))
    done
    [ "${count}" -ge 1 ]
}

@test "a kernel record for another flavor is not used for main" {
    write_record "$(yq '.defaults.version' "${WORK}/images.yaml")" coreos-stable
    cd "${WORK}" || return 1
    run "${JUST_BIN}" cache-kernel-version
    [ "${status}" -ne 0 ]
    [[ "${output}" == *"Discarding invalid ${RECORD}"* ]]
    [ ! -e "${RECORD}" ]
}
