#!/usr/bin/env bats
# build-kmod-zfs.sh must refuse a ZFS release it cannot verify, before it
# unpacks anything: the kernel module built from that source is signed. Every
# real build takes the passing path, so only these tests reach the refusals.
#
# The block is cut out of the script and run with a stub `gpg` and `tar`. The
# fingerprint list, the checksum check and the exit codes are the real ones.

load helpers

SCRIPT="${REPO_ROOT}/build_files/zfs/build-kmod-zfs.sh"

# Prints the script from the key import through the unpacking.
extract_verification() {
    local out
    out="$(awk '
        /^echo "Import pinned OpenZFS release keys"$/ { f = 1 }
        f { print }
        f && /^tar / { exit }
    ' "${SCRIPT}")"
    [[ "${out}" == 'echo "Import pinned'*'gpg --verify'*'sha256sum -c'*$'\ntar '* ]] || {
        echo "source verification block not found in build-kmod-zfs.sh" >&2
        return 1
    }
    printf '%s\n' "${out}"
}

setup() {
    require_tools sha256sum diff awk
    WORK="${BATS_TEST_TMPDIR}/work"
    mkdir -p "${WORK}" "${BATS_TEST_TMPDIR}/stubs"
    {
        printf 'set -euo pipefail\nZFS_VERSION=9.9.9\n'
        extract_verification
    } >"${BATS_TEST_TMPDIR}/verify.sh"

    # What a good release looks like. The tests below break one thing each.
    echo source >"${WORK}/zfs-9.9.9.tar.gz"
    (cd "${WORK}" && sha256sum zfs-9.9.9.tar.gz >signed-checksum)
    cat >"${WORK}/keys" <<'KEYS'
pub:-:4096:1:B97467AAC77B9667:::::::
fpr:::::::::29D5610EAE2941E355A2FE8AB97467AAC77B9667:
sub:-:4096:1:1111111111111111:::::::
fpr:::::::::1111111111111111111111111111111111111111:
pub:-:4096:1:0AB9E991C6AF658B:::::::
fpr:::::::::C33DF142657ED1F7C328A2960AB9E991C6AF658B:
pub:-:4096:1:6AD860EED4598027:::::::
fpr:::::::::4F3BA9AB6D1F8D683DC2DFB56AD860EED4598027:
KEYS

    # BAD_SIGNATURE names the signature file that does not verify.
    cat >"${BATS_TEST_TMPDIR}/stubs/gpg" <<'STUB'
#!/usr/bin/env bash
case " $* " in
    *" --import "*) ;;
    *" --list-keys "*) cat keys ;;
    *" --verify "*) [[ "$2" != "${BAD_SIGNATURE:-}" ]] ;;
    *" --decrypt "*) cat signed-checksum ;;
    *) echo "stub gpg: unexpected arguments: $*" >&2; exit 99 ;;
esac
STUB
    printf '#!/bin/sh\necho UNPACKED\n' >"${BATS_TEST_TMPDIR}/stubs/tar"
    chmod +x "${BATS_TEST_TMPDIR}"/stubs/*
}

run_verification() {
    cd "${WORK}" || return 1
    PATH="${BATS_TEST_TMPDIR}/stubs:${PATH}" run bash "${BATS_TEST_TMPDIR}/verify.sh"
}

# refused <message>: the run stopped with exit 1 and that message, unpacking nothing.
refused() {
    if [[ "${status}" -ne 1 || "${output}" != *"$1"* || "${output}" == *UNPACKED* ]]; then
        printf 'expected a refusal with "%s", got status %s:\n%s\n' "$1" "${status}" "${output}" >&2
        return 1
    fi
}

@test "zfs source: a release that verifies is unpacked" {
    run_verification
    [ "${status}" -eq 0 ]
    [[ "${output}" == *UNPACKED* ]]
}

@test "zfs source: a keyring with an extra, missing or different primary key is refused" {
    local good
    good="$(cat "${WORK}/keys")"

    printf '%s\npub:-:4096:1:2222222222222222:::::::\nfpr:::::::::2222222222222222222222222222222222222222:\n' "${good}" >"${WORK}/keys"
    run_verification
    refused "OpenZFS key fingerprints differ from the pinned list"

    printf '%s\n' "${good}" | head -n 6 >"${WORK}/keys"
    run_verification
    refused "OpenZFS key fingerprints differ from the pinned list"

    printf '%s\n' "${good/29D5610E/39D5610E}" >"${WORK}/keys"
    run_verification
    refused "OpenZFS key fingerprints differ from the pinned list"
}

@test "zfs source: a tarball whose signature does not verify is refused" {
    export BAD_SIGNATURE=zfs-9.9.9.tar.gz.asc
    run_verification
    refused "ZFS tarball signature verification FAILED!"
}

@test "zfs source: a checksum file whose signature does not verify is refused" {
    export BAD_SIGNATURE=zfs-9.9.9.sha256.asc
    run_verification
    refused "Checksum signature verification FAILED!"
}

@test "zfs source: a tarball that does not match the signed checksum is refused" {
    echo changed >>"${WORK}/zfs-9.9.9.tar.gz"
    run_verification
    refused "Checksum verification FAILED!"
}

@test "zfs source: a signed checksum file with no checksum in it is refused" {
    : >"${WORK}/signed-checksum"
    run_verification
    refused "Checksum verification FAILED!"
}
