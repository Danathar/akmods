#!/usr/bin/env node
// PreToolUse hook for Claude Code's Bash tool (wired up in .claude/settings.json).
//
// Threat model: this hook prevents an agent that is following instructions
// from carelessly or accidentally (a) writing to the wrong GitHub repository,
// most importantly the read-only upstream ublue-os/akmods, (b) running
// destructive git commands, (c) running builds, kernel downloads, pushes,
// `sudo`, package installs, local containers or signing on the developer's
// workstation, and (d) writing real signing keys into certs/. It is NOT a
// sandbox against deliberate obfuscation (eval of built strings, shell
// variables, scripts written to disk and executed, aliases, ...). The real
// boundaries are token scope, repository access and review of the changes;
// findings that need deliberate obfuscation are out of scope here.
//
// Why: this repository (Danathar/akmods) is a fork of ublue-os/akmods. A bare
// `gh` write in a clone resolves its target from git remotes or gh's default,
// which is how an agent files an issue or PR on the upstream. And the
// Justfile's `build`/`test`/`fetch-kernel` recipes download kernels and run
// podman builds, `sudo`/dnf-based scripts install packages: on an immutable
// Fedora workstation that is real damage, and the fork's verification belongs
// in GitHub Actions. See FORK-PATCHES.md for the fork's operational state.
//
// Protocol (https://docs.anthropic.com/en/docs/claude-code/hooks): the hook
// receives JSON on stdin ({ tool_name, tool_input: { command }, cwd }), where
// cwd is the shell's directory, which Claude Code keeps between Bash calls. Exit 0 lets
// the call proceed; exit 2 blocks it and feeds stderr back to the model.
//
// Rule list (fail closed when unsure):
//   GitHub
//   G1  gh pr|issue|discussion|release|workflow|run|label|repo|secret|variable|
//       ruleset|cache|codespace writes that are not read-only and do not target
//       Danathar/akmods via --repo/-R or a GH_REPO= prefix; a write naming a
//       github.com URL of another repository (ublue-os/akmods included).
//   G2  gh groups outside the read-only allowlist (unknown groups, `gh alias`).
//   G3  gh api with a mutating method (or -f/-F/--input body) outside
//       repos/Danathar/akmods; GraphQL mutations or opaque queries.
//   G4  gh pr create without an explicit --base main and --head <branch>.
//   G5  Repository-settings writes even on Danathar/akmods: gh secret|variable
//       writes, gh ruleset writes, gh workflow enable|disable, gh repo
//       edit|delete|archive|rename, and gh api writes to actions/secrets,
//       actions/variables, workflow enable/disable, rulesets, branch
//       protection, hooks, keys, collaborators.
//   git
//   T1  git push with force, --mirror, --repo, a remote other than `origin`
//       (so `git push upstream` and pushing to any URL, the ublue-os/akmods
//       URL included, are refused), or no explicit remote; git push that
//       deletes remote refs (--delete, -d, --prune, an `origin :ref` refspec).
//       A long push option is also refused when abbreviated, as git accepts
//       it (`--force-w`, `--mirr`, `--del`, `--rep=URL`).
//   T2  git config / git remote changes that re-point `origin`, give any
//       remote a push URL other than DISABLE, or touch url.*/credential.*.
//   T3  git options that write a file, read outside the repository or run a
//       program on the pre-approved read commands (--output, --no-index,
//       --ext-diff, git grep -O, any unambiguous prefix of these such as
//       --out, --exec-path, `-c diff.external=` ...);
//       --upload-pack (and its abbreviations such as --upl), --exec and
//       clone/ls-remote -u on git fetch|pull|clone|ls-remote|archive, which
//       run the named program; `-c protocol.*` (protocol.ext.allow=always);
//       GIT_* / PAGER / EDITOR variables other than identity and no-op pagers,
//       also exported by `declare -x`/`typeset -x`, or assigned by any form
//       (plain statement, declare, readonly, read, printf -v, for) once the
//       command text turns allexport on anywhere (`set -a`, `set -o allexport`,
//       `shopt -so allexport`, `bash -a`; `set +a` does not undo the export and
//       the order in the text does not matter). Any of those forms also counts
//       as exported without allexport when the variable already is: one this
//       hook inherited, one exported earlier in the command, or a pager or
//       editor variable (sessions usually export those, so always).
//       An export counts for every command on the line, also one in a
//       substitution, a function body, a trap action or a loop, and one written
//       before the export. A variable in front of a shell, eval, find or a
//       function call counts for the commands those run, and one in front of
//       `exit` or `source` for the action of a trap on the line.
//   T4  git, node, a shell, or a program S1 reads (jq, yq, shellcheck,
//       actionlint, bats, checkbashisms, shfmt) run through xargs (run-time
//       arguments: `echo ~/.pypirc | xargs shellcheck`, `xargs -a list shellcheck`).
//   T5  `bash -n` with a word starting with + or one bash could expand into one.
//   T6  removing or overwriting the GIT_CONFIG_* variables that .claude/
//       settings.json uses to set safe.bareRepository=explicit: `unset`,
//       `declare`/`typeset`/`local +x`, `env -u`/`--unset` naming one, a
//       `GIT_CONFIG_*=...` statement or such an operand of declare/typeset/
//       local/readonly; and git run behind `env -i`, `--ignore-environment`,
//       a lone `-`, or `exec -c`, which empty its environment.
//   T7  an assignment to HOME, XDG_CONFIG_HOME or PATH (or `NAME+=`): in front
//       of any command, through `env NAME=value`, as a statement of its own,
//       or as an operand of export/declare/typeset/local/readonly. The first
//       two choose the global git config file, PATH chooses which git runs.
//       The same names, and the GIT_CONFIG_* ones of T6, assigned by read,
//       mapfile/readarray, getopts, printf -v, let, a for/select loop
//       variable, `wait -p`, or named in an arithmetic command or expansion
//       (`(( PATH = 1 ))`, `: $(( HOME = 1 ))`, `$[ HOME = 1 ]`), in the
//       offset or length of a substring (`${x:HOME=1}`, `${x:0:HOME=1}`), in
//       an integer-test operand inside `[[ ]]` (`[[ x=HOME=1 -eq 1 ]]`), in
//       any value given to an integer variable (`declare -i n; n=HOME=5`;
//       filling one with read, mapfile, printf -v, for, select, getopts or
//       `${n:=...}` is refused whatever the value, and OPTIND, RANDOM, SRANDOM
//       and HISTCMD are integer variables already), as a descriptor variable
//       or its subscript (`exec {HOME}>/dev/null`), as element 0
//       (`PATH[0]=x`), or through a nameref (`declare -n r=HOME; r=/tmp`; a
//       nameref with no target, one that appends to its target, one that
//       names an integer variable, and `for r` over a nameref are refused).
//       `command`'s own options do not hide the builtin behind them
//       (`command -p printf -v HOME 1`).
//   T8  an assignment, in any T7 form, to LD_* (the dynamic linker loads a
//       library into any program), BASH_ENV (bash runs that file before a
//       script such as bats), SHELLOPTS or PS4 (tracing runs the substitution
//       in PS4); a BASH_FUNC_*%% operand of env (bash imports the function).
//       `${NAME=word}` and `${NAME:=word}` count as assigning NAME (T3, T7).
//   node
//   N1  `node --test` with any option outside the test-runner allowlist, and
//       node with NODE_OPTIONS or another NODE_* variable. `node --test` after a
//       directory change (see C1).
//   Host safety
//   H1  just: only read-only evaluation (`--list`, `--evaluate`, `--dry-run`,
//       `--show`, `--summary`, `--dump`, `--fmt --check`, bare `just`). Naming
//       any recipe without a read flag is refused: build, test, fetch-kernel,
//       push, manifest, clean, generate-workflows, ... `--edit`, `--command`,
//       `--shell*`, `--init`, `--choose` are refused. Variable overrides
//       (`--set NAME VALUE`, `--set=...`, `NAME=VALUE` before or after `--`)
//       are refused too: the Justfile builds `shell()` commands from its
//       variables while evaluating, so overriding one (e.g. `yq`) runs any
//       program even under `--evaluate`/`--dry-run`. So is choosing another
//       justfile or environment file (`--justfile`/`-f` other than this
//       checkout's Justfile, `--justfile-name`, `-g`, `-d`, `--dotenv-path`,
//       `--dotenv-filename`, a `DIR/recipe` argument, any JUST_* variable):
//       evaluation runs every backtick and shell() in it. `--dotenv-command`
//       runs its command outright. Any `just` after a directory change (C1).
//   H2  Executing fetch-kernel.sh, build_files/**/*.sh or tests/e2e/**/*.sh:
//       directly, via a shell, source, `.`, wrappers, systemd-run, stdin, or
//       as a bats operand or --setup-suite-file (bats runs the top level of
//       every file it is given; a glob, brace or $ in those words is refused
//       too). `find -exec` with `{}` where a host script would run is refused
//       (`-exec {} ;`, `-exec bash {} ;`): {} can be any file find reaches.
//       shellcheck, `bash -n`, cat, grep, bats on tests/unit are fine.
//   H3  sudo / doas / pkexec / run0 / su / runuser in any position of a
//       wrapper chain, behind `find -exec` included; distrobox enter /
//       toolbox run|enter (the real container).
//   H4  dnf/dnf5/yum/microdnf subcommands other than read-only queries;
//       rpm install/upgrade/freshen/erase modes; rpm-ostree / bootc / pkcon
//       subcommands other than read-only ones.
//   H5  podman/docker/nerdctl (and `container|image|system ...` groups): only
//       read-only queries (ps, images, inspect, ls, ...); build, run, push,
//       pull, login, exec, system prune and the rest are refused.
//   H6  cosign other than verification (sign, attest, generate-key-pair,
//       login, ...); skopeo other than inspect/list-tags.
//   Pre-approved linters and test runners
//   L1  Options that make them run a program they are handed or write files:
//       actionlint -shellcheck/-pyflakes with a value (an empty value, which
//       turns the integration off, is fine); yq -i/--inplace, -s/--split-exp,
//       --split-exp-file and --security-enable-system-operator; bats (also
//       through npx) -F/--formatter or --report-formatter naming anything but
//       a built-in formatter, --parallel-binary-name, a file operand or
//       --setup-suite-file value that may lie outside the checkout (bats sources
//       it), and an -o/--output or --gather-test-outputs-in folder that may lie
//       outside it (bats writes there; `-o tests/out` is fine); the
//       BATS_FORMATTER, BATS_REPORT_FORMATTER, BATS_REPORT_FILENAME,
//       BATS_REPORT_OUTPUT_DIR and BATS_PARALLEL_BINARY_NAME variables, in front
//       of bats or npx bats or exported earlier, on the same terms; in front of
//       npx bats or exported earlier, NODE_OPTIONS and the other NODE_* variables
//       N1 refuses, any npm_config_* variable, in either case, PREFIX and DESTDIR.
//       A redirection that writes a file on any pre-approved command (shellcheck,
//       jq, yq, actionlint, bats, `bash -n`, `just --list` and the other read
//       forms of just; git is covered by K1 below): `shellcheck --version >FILE`
//       empties FILE before shellcheck starts (#449).
//   Working directory
//   C1  just, `node --test` and bats (also through npx) when the working
//       directory may differ from the checkout root: `cd`, `pushd` or `popd`
//       anywhere in the same command line (a `( cd DIR && ... )` subshell or a
//       substitution included, or reached through eval, a `function` body or an
//       expanded command name such as `$X`), `env -C DIR`, chroot, nsenter,
//       `unshare --wd|--root`, or `find -execdir|-okdir`. just looks for its justfile from the
//       current directory upwards, so `cd sub && just --evaluate` evaluates
//       sub/justfile, and `--justfile Justfile`, `node --test .claude/hooks/tests`
//       and `bats tests/unit` name files relative to it: the pre-approved forms
//       would run another directory's code. Run them from the checkout root.
//       A session whose directory (`cwd`) is not the checkout root counts as
//       moved, since an earlier call's cd carries over.
//   C2  git after a directory change that may leave the checkout: cd or
//       pushd to anything but one literal directory that is the checkout or
//       under it (a bare cd, `cd -`, an option, a `..` part, `~`, `$`, a
//       backtick or glob, a relative name while CDPATH is set, a second change
//       in the same command line), every popd and `eval cd`, wherever the
//       change stands (after `;`, `&&`, `if`, `do`, `!`, in a subshell), and
//       env -C, chroot, nsenter, `unshare --wd|--root`, `find -execdir` and
//       `git -C DIR` outside the checkout; git under systemd-run,
//       flatpak-spawn or bwrap, whatever options they are given; and any git
//       argument that starts with `$HOME`, `${HOME}`, `~`, `$PWD`, `$OLDPWD` or
//       `$TMPDIR`, a long option's value (`--contents=$HOME/x`) included. On a
//       line that mentions ln, mv or cp every cd, pushd or popd counts as
//       leaving, and `git -C` is refused: they can turn the folder into a link
//       out of the checkout first (`ln -s /tmp t && cd t`,
//       `mv out tests && git -C tests log -p`). Outside any repository `git diff`
//       falls back to --no-index and reads two plain files, so
//       `cd /tmp && git diff -- x .env` printed /tmp/.env while both operands
//       looked like paths in the tree. `cd tests && git log` still runs.
//       A session whose directory (`cwd`) is outside the checkout counts as
//       having left it.
//   Secret files
//   S1  jq, yq, shellcheck, actionlint and bats (pre-approved with any arguments),
//       a shell run without -c (the pre-approved `bash -n`), and `git diff` with
//       a path operand print lines of the files they read. Each is refused when
//       an operand, an `--option=VALUE` value or a `<` stdin file names one that
//       holds secrets: .env and .env.*, .netrc, .npmrc, .git-credentials, *.key,
//       *.pem, *.priv, *.p12, *.pfx, *.jks, SSH private keys (id_rsa, id_dsa,
//       id_ecdsa, id_ed25519, anything under .ssh/ at any depth but *.pub), gh/hosts.yml,
//       .docker/config.json, containers/auth.json, git/credentials,
//       .aws/credentials, .kube/config and gcloud/application_default_credentials.json. Brace
//       forms are read, and a wildcard that can match such a name (`.e*`,
//       `*.key`) counts. For jq and yq a bare word such as `.data.key` is a
//       filter, not a file. Any git command is also refused with such a file
//       on stdin (`git log --stdin <.env`) or as an output redirection target
//       (`git diff HEAD >.env`). A redirection written after a group closer
//       (`{ git log --stdin; } <.env`, `done >.env`, `coproc { ...; } <.env`)
//       counts for every command in the line, and `exec <.env` (or `exec
//       3<.env`) is refused, as is a `trap` action that does so, because it
//       leaves the file on stdin for every later reader.
//       shellcheck and `bash -n` (sh -n, ...) also read only files inside the
//       checkout, since no list of names covers every token file in a home
//       folder (`~/.pypirc`): an operand, `--option=VALUE` value or `<` stdin
//       file starting with `~` or holding `$` or a backtick, an absolute path
//       outside the checkout, a relative one that climbs out with `..` (or a
//       wildcard that matches `..`), and any relative one once the line or
//       session has left the checkout (any with `..` once it has moved) is refused.
//       shellcheck's --check-sourced (`-a`, in a cluster such as `-xa`, or any
//       prefix of the long option down to `--ch`) is refused: it prints every
//       line of a file a script sources, and a here-string script
//       (`shellcheck -x -a - <<<'source ./.env'`) names that file in no operand.
//       An assignment to SHELLCHECK_OPTS, which shellcheck reads as extra options
//       and operands, is refused wherever it stands (in front of a command,
//       through env, as a statement, with export/declare, read and the like).
//       A redirection on eval (`eval git diff HEAD >.env`, `eval '...' <.env`)
//       applies to every command its text runs, and one on the call of a shell
//       function (`f() { git diff HEAD; }; f >.env`, also `function f`, a
//       compound body, a body calling a function defined later, a function
//       defined inside eval text, a call inside eval text) applies to every
//       command its body runs: each segment of the line, and of the eval text
//       in it, is checked again as though the call's redirection were written
//       on it. `2>&1` and /dev/null name no file and pass.
//   Signing material
//   K1  Writes (redirect, tee, cp, mv, install, ln, truncate, rsync, dd of=,
//       openssl -out/-keyout (also -out=FILE), sed -i, curl -o/--output-dir,
//       wget -O/-P, tar -x -C, unzip -d) to anything under certs/ other than
//       *.test, or to any .priv/.key/.pem/.p12/.pfx file. After a cd/pushd into
//       certs/ anywhere in the command line, or when the session's cwd is already
//       under the checkout's certs/, a relative target counts as under certs/,
//       and so does the current directory that curl -O, wget, tar -x and unzip
//       write into when no destination is given.
//       Any other command that names a path under certs/ (other than *.test)
//       is refused too, unless it only reads it: cat, less (no -o/-O/--log-file),
//       head, tail, ls, stat, file, wc, grep/rg, find without -delete/-exec/
//       -ok/-fprint/-fls, sha*sum, md5sum, diff, cmp, echo, printf, test/[/[[,
//       openssl with certs/ only after -in and no -out/-keyout, and git
//       log/show/diff/status/blame/ls-files. The words read are each operand,
//       each --opt=value value and each value attached to a short option, so
//       `git checkout evil -- certs/production/KSIGN.der`, `patch certs/x`,
//       `bsdtar -xf a -C certs/production` and `rm -r certs` are refused
//       without being listed (#294).
//       The checkout's cosign.pub (the key users verify signed images against)
//       and .claude/settings.json or settings.local.json in any folder (the
//       permission rules and this hook's registration) are refused as write
//       targets the same way, a redirection included (`git diff HEAD >cosign.pub`,
//       `>>.claude/settings.json`, a wildcard that can match either name); a
//       cosign.pub at an absolute path outside the checkout is only a copy.
//       git's configuration files and hooks are refused as write targets too: .git/config (and
//       config.worktree), anything under .git/hooks/, ~/.gitconfig and
//       ~/.config/git/config (`git log -1 >>.git/config` adds a core.fsmonitor
//       the next git status runs); after a cd, a relative `config` counts too.
//       A pre-approved git command (status, diff, log, show, branch, fetch)
//       writes no file at all: a redirection onto any path is refused
//       (`git log -1 >.claude/hooks/guard-bash.mjs` replaces this hook,
//       `git log -1 >notes.txt` writes a file no list names), after a group
//       closer, on eval and on a function call as above. Only a descriptor
//       copy (`2>&1`, `>&-`), /dev/null, /dev/stdout, /dev/stderr, /dev/tty
//       and /dev/fd/N pass.
//       Behind xargs the names arrive on stdin, so a command that is not on
//       that read-only list is refused when its input can name certs/: the
//       session is under certs/, or a segment piped into it, a here-string or
//       a heredoc names certs/ (`find certs | xargs rm`, #299).
//
// Parsing notes: redirections (`>log`, `2>&1`, `&>f`, `<file`) end the word
// and are not arguments, but `>` targets are remembered for K1. A shell with
// no script operand that reads a host-modifying script on stdin counts as
// running it. Text the line itself feeds such a shell (what `echo` or `printf`
// pipes into it, a here-string, a here-document) is checked as if typed (#491);
// any other quoted heredoc body is data. Wrappers (env, timeout, xargs,
// time, flock, watch, taskset, chrt, unshare, nsenter, setpriv, chroot,
// busybox, exec -a, ...) are looked through to the command they run, not to
// a later argument; so are `find -exec|-execdir|-ok|-okdir CMD ... ;`, the
// body after `function NAME` and the command after `coproc`. Behind any
// other program (`setarch x86_64`, `prlimit`, `strace -o log`,
// `script -qc '...'`), each later word naming a command this hook checks, and
// each command string a word carries, is checked as though it stood alone; a
// host-modifying script named there is not, since `less fetch-kernel.sh` and
// a program that runs it look alike. A command name is read as the shell
// builds it: `$'...'` escapes are decoded (`$'\x67it'` is git), a brace group
// or sequence that can expand to a checked command (`{git,}`, `{g..g}it`) is
// refused, and a wildcard (`/usr/bin/g?t`, `[[:alpha:]]it`, an extended glob
// group such as `g@(i)t`, or `g?t` beside a file named git) is read as the checked
// program it matches; a command name made only of wildcards (`*`) is refused.
// `NAME+=value` in front of a command is read as an assignment. Read-only gh
// commands (view, list, status, diff, checks, api GET, ...) are always
// allowed. The command is split into segments on && || ; | & newlines,
// subshells and command substitutions; shell -c, eval, watch and
// `flock FILE -c` strings are analysed recursively. Quoted text is data, so
// a quoted "sudo" inside an `echo` is fine.
//
// Layout: the reading described in these notes (words, quotes, `$'...'`,
// substitutions and heredocs, brace and wildcard names, wrappers and the
// commands they run, shell and fish command strings, the git option, config
// and environment rules, the time budget) lives in shell-reader.mjs. That file
// names no repository and is kept byte-identical in every repository that
// carries this guard (its sha256 is pinned by scripts/tests/shell-reader.test.mjs);
// a reading fix is made in Danathar/akmods first and then copied. This file
// holds this repository's rules (the list above), its messages and the hook's
// entry point, and imports the reader.

import { basename, dirname, normalize, relative, resolve } from 'node:path';
import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
// Reading the command line as the shell would is shared with the other
// repositories that carry this guard; see shell-reader.mjs.
import {
    ANSI_C_ESCAPES,
    ARGUMENT_ONLY_PROGRAMS, braceForms, BUDGET_MS, changesDirectory, CHDIR, closeParen, COMMAND_STRING_SEPARATORS, commandNameReader,
    commandStrings, EXEC_GIT_CONFIG, expandWrapperOptions, extractSubstitutions, FIND_EXEC, firstWord, fishScripts,
    GIT_EXEC_OPTION, GIT_SHORT_UPLOAD_PACK, GIT_UPLOAD_PACK_OPTION, GIT_UPLOAD_PACK_SUBCOMMANDS, globMatches, isAssignment,
    KEYWORDS, MAX_UNLISTED_INNER, OverBudget, PROGRAM_ENV, REFUSED_GIT_OPTION, RISKY_GIT_CONFIG, riskyEnv, SAFE_ENV, SHELLS, spend,
    startBudget, tokenize, unquoted, walkExpanded, WATCHED_ENV, WRAPPERS, wrapperTarget,
} from './shell-reader.mjs';

// Kept importable from here, where they were defined before the split.
export { BUDGET_MS, extractSubstitutions, tokenize } from './shell-reader.mjs';

export const REPO = 'danathar/akmods';
export const UPSTREAM = 'ublue-os/akmods';

const GUIDANCE =
    'Hard rules for this repository: never run `just build|test|fetch-kernel|push|manifest|clean`, sudo, a package install, ' +
    '`podman build|push|login|system prune` or `cosign sign` on this workstation (container and build verification run in ' +
    'GitHub Actions on the pull request), and never write real signing keys into certs/. ' +
    'GitHub writes go to Danathar/akmods (add `--repo Danathar/akmods`); ublue-os/akmods is the read-only upstream. ' +
    'Git pushes only to `origin`.';

/** True for the read-only upstream (ublue-os/akmods) in any repo spelling. */
function isUpstream(value) {
    return normalizeRepo(value) === UPSTREAM;
}

// Non-read gh actions that change repository settings even on the target repo.
const GH_SETTINGS_WRITES = {
    secret: ['*'],
    variable: ['*'],
    ruleset: ['*'],
    workflow: ['enable', 'disable'],
    repo: ['edit', 'delete', 'archive', 'unarchive', 'rename'],
};
const GH_API_SETTINGS = /^(actions\/(secrets|variables)|actions\/workflows\/[^/]+\/(enable|disable)|rulesets|branches\/[^/]+\/protection|hooks|keys|collaborators)(\/|\?|$)/i;

// gh command groups whose non-read actions mutate a repository.
// Value = actions that are read-only (or purely local) and need no --repo.
const GH_GROUPS = {
    pr: ['view', 'list', 'status', 'diff', 'checks', 'checkout'],
    issue: ['view', 'list', 'status'],
    release: ['view', 'list', 'download', 'verify', 'verify-asset'],
    workflow: ['view', 'list'],
    run: ['view', 'list', 'watch', 'download'],
    label: ['list'],
    repo: ['view', 'list', 'clone', 'gitignore', 'license'],
    secret: ['list'],
    variable: ['list', 'get'],
    ruleset: ['list', 'view', 'check'],
    cache: ['list'],
    discussion: ['view', 'list'],
    codespace: ['list', 'view', 'logs', 'ports'],
};

// gh groups outside GH_GROUPS that may run without a repo target.
// true = every action is read-only or local; array = only those actions.
const GH_OTHER_READONLY = {
    auth: ['status'],
    browse: true,
    search: true,
    status: true,
    config: ['get', 'list'],
    alias: ['list'],
    extension: ['list', 'search', 'browse'],
    'ssh-key': ['list'],
    'gpg-key': ['list'],
    org: ['list'],
    project: ['list', 'view', 'field-list', 'item-list'],
    attestation: ['verify', 'inspect', 'trusted-root'],
    completion: true,
    help: true,
    version: true,
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Normalise OWNER/REPO, HOST/OWNER/REPO, or a github URL to "owner/repo". */
export function normalizeRepo(value) {
    return String(value)
        .trim()
        .toLowerCase()
        .replace(/^(?:https?:\/\/|git@|ssh:\/\/git@)?github\.com[/:]/, '')
        .replace(/\.git$/, '')
        .replace(/\/+$/, '');
}

/** True if a word is a github.com URL (or git@/ssh form) for a repository other than REPO. */
export function namesOtherRepo(word) {
    const m = /^(?:https?:\/\/|git@|ssh:\/\/git@)github\.com[/:]([^/\s]+\/[^/\s]+?)(?:\.git)?(?:\/.*)?$/i.exec(
        String(word)
    );
    return m !== null && m[1].toLowerCase() !== REPO;
}

function isTarget(value) {
    return normalizeRepo(value) === REPO;
}

/**
 * Extract the effective --repo/-R value from gh args, or null. gh honours the
 * LAST repeated flag, so a fork flag followed by another repo must not pass:
 * if any value is not the fork, that one is returned; otherwise the last.
 */
function repoFlag(args) {
    const values = [];
    for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (a === '--repo' || a === '-R') values.push(args[++i] ?? '');
        else if (a.startsWith('--repo=')) values.push(a.slice(7));
        else if (a.startsWith('-R') && a.length > 2 && !a.startsWith('--')) values.push(a.slice(2));
    }
    if (!values.length) return null;
    return values.find((v) => !isTarget(v)) ?? values[values.length - 1];
}

const block = (reason) => ({ blocked: true, reason: `${reason}\n${GUIDANCE}` });

// ---------------------------------------------------------------------------
// gh
// ---------------------------------------------------------------------------

function checkGhApi(args) {
    let method = null;
    let hasBody = false;
    const positionals = [];
    for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (a === '-X' || a === '--method') method = (args[++i] ?? '').toUpperCase();
        else if (a.startsWith('--method=')) method = a.slice(9).toUpperCase();
        else if (/^-X./.test(a)) method = a.slice(2).toUpperCase();
        else if (['-f', '-F', '--field', '--raw-field', '--input'].includes(a)) {
            hasBody = true;
            i++;
        } else if (/^--(field|raw-field|input)=/.test(a) || /^-[fF]./.test(a)) hasBody = true;
        else if (['-H', '--header', '--hostname', '-q', '--jq', '-t', '--template', '--cache'].includes(a)) i++;
        else if (!a.startsWith('-')) positionals.push(a);
    }
    const endpoint = (positionals[0] ?? '').replace(/^\/+/, '');
    const mutating = method ? !['GET', 'HEAD'].includes(method) : hasBody;
    const isGraphql = endpoint.toLowerCase() === 'graphql';

    if (isGraphql) {
        // GraphQL is always POST; allow queries, refuse mutations (target unknowable).
        if (args.some((a) => /\bmutation\b/i.test(a))) {
            return block('Blocked: `gh api graphql` mutation. The target repository cannot be verified.');
        }
        // The query must be a visible literal: a body from a file/stdin (--input,
        // query=@file) or a shell variable could hide a mutation.
        const query = args.map((a) => /^query=([\s\S]*)$/.exec(a)).find(Boolean);
        const opaque =
            args.some((a) => a === '--input' || a.startsWith('--input=')) ||
            !query ||
            /^[@$]/.test(query[1]);
        if (opaque) {
            return block('Blocked: `gh api graphql` without an inline literal `-f query=...`; the request cannot be inspected for mutations.');
        }
        return null;
    }
    if (!mutating) return null;

    // `{owner}/{repo}` placeholders resolve to gh's default repo, which may be a different repository.
    const m = /^repos\/([^/]+\/[^/?#]+)(?:[/?#]|$)/i.exec(endpoint);
    if (m && m[1].toLowerCase() === REPO) {
        const sub = endpoint.slice(m[0].length);
        if (GH_API_SETTINGS.test(sub)) {
            return block(`Blocked: mutating \`gh api\` call to "${endpoint}" changes secrets, rulesets, branch protection or workflow enablement; ask the owner.`);
        }
        return null;
    }

    return block(
        `Blocked: mutating \`gh api\` call (${method ?? 'implicit POST'}) to "${endpoint || '?'}"; ` +
            'only paths under repos/Danathar/akmods are allowed.' +
            (m && m[1].toLowerCase() === UPSTREAM ? ` ${UPSTREAM} is the read-only upstream.` : '')
    );
}

function checkGh(args, envRepo) {
    // Locate group and action (first two non-flag words).
    // The value of --repo/-R is not a command word, wherever the flag sits
    // (`gh -R chrisvel/tududi pr create` must still resolve to group "pr").
    const plain = args.filter((a, n) => !a.startsWith('-') && !['--repo', '-R'].includes(args[n - 1]));
    const group = plain[0];
    if (!group) return null;

    if (group === 'api') return checkGhApi(args.slice(args.indexOf('api') + 1));
    if (!Object.hasOwn(GH_GROUPS, group)) {
        // Fail closed: groups outside GH_GROUPS pass only via the explicit
        // read-only allowlist (GH_OTHER_READONLY). This also covers `gh alias set`,
        // which could define an alias that hides a write.
        const allowed = GH_OTHER_READONLY[group];
        if (allowed === true || (Array.isArray(allowed) && allowed.includes(plain[1] ?? ''))) return null;
        return block(
            `Blocked: \`gh ${group} ${plain[1] ?? ''}\` is not on the read-only allowlist ` +
                '(unknown or mutating gh command; the target repository cannot be verified).'
        );
    }

    const action = plain[1] ?? '';
    const flagRepo = repoFlag(args);
    const target = flagRepo ?? envRepo;

    if (group === 'repo' && action === 'set-default') {
        const rest = plain.slice(2);
        if (args.includes('--view') || args.includes('-v')) return null;
        if (rest.length === 1 && isTarget(rest[0])) return null;
        return block('Blocked: `gh repo set-default` must be `gh repo set-default Danathar/akmods` (or --view).');
    }

    if (GH_GROUPS[group].includes(action)) return null; // read-only
    if (GH_SETTINGS_WRITES[group]?.includes(action) || GH_SETTINGS_WRITES[group]?.includes('*')) {
        return block(
            `Blocked: \`gh ${group} ${action}\` changes repository settings, secrets or workflow enablement ` +
                '(the Build workflows are disabled on purpose; see FORK-PATCHES.md). Ask the owner.'
        );
    }

    // A write whose arguments name another repository's github.com URL
    // (`gh pr merge https://github.com/other/x/pull/1`): gh uses the URL, not
    // --repo, so it is refused even when --repo points at this repository.
    const other = args.find(namesOtherRepo);
    if (other !== undefined) {
        return block(
            `Blocked: \`gh ${group} ${action}\` names another repository ("${other}").` +
                (isUpstream(other) ? ` ${UPSTREAM} is the read-only upstream.` : '')
        );
    }

    if (group === 'repo') {
        // Repo-scoped writes take the repo as a positional argument.
        const positional = plain.slice(2);
        if (isTarget(flagRepo ?? '') || (positional.length && isTarget(positional[0])) || isTarget(envRepo ?? '')) return null;
        return block(`Blocked: \`gh repo ${action}\` without an explicit Danathar/akmods target.`);
    }

    if (target === null) {
        return block(`Blocked: \`gh ${group} ${action}\` has no --repo/-R/GH_REPO; gh would resolve the repository from git remotes or its default. ` +
            'An exported GH_REPO counts only when the command starts with that export and has no `&` other than in `&&` or a redirection (a quoted one counts too), and one that a later command changes or removes counts as none.');
    }
    if (!isTarget(target)) {
        return block(
            `Blocked: \`gh ${group} ${action}\` targets "${target}", not Danathar/akmods.` +
                (isUpstream(target) ? ` ${UPSTREAM} is the read-only upstream: never open PRs, issues or comments there.` : '')
        );
    }
    if (group === 'pr' && action === 'create') return checkPrCreate(args);
    return null;
}

/** Convention: PRs are created with an explicit `--base main` and `--head <branch>`. */
function checkPrCreate(args) {
    // Flags whose value must be skipped so e.g. `--body "-Bump deps"` is not read as `-B`.
    const takesValue = new Set([
        '--title', '-t', '--body', '-b', '--body-file', '-F', '--label', '-l', '--assignee', '-a',
        '--reviewer', '-r', '--milestone', '-m', '--project', '-p', '--template', '-T',
    ]);
    const flagValue = (long, short) => {
        let found = null;
        for (let i = 0; i < args.length; i++) {
            const a = args[i];
            if (a === long || a === short) found = args[i + 1] ?? '';
            else if (a.startsWith(`${long}=`)) found = a.slice(long.length + 1);
            else if (a.startsWith(short) && a.length > 2 && !a.startsWith('--')) found = a.slice(2); // -Bdevelop
            if (a === long || a === short || takesValue.has(a)) i++; // skip this flag's value
        }
        return found; // gh honours the last occurrence of a repeated flag
    };
    const base = flagValue('--base', '-B');
    const head = flagValue('--head', '-H');
    if (base !== 'main') {
        return block('Blocked: `gh pr create` needs an explicit `--base main`.');
    }
    if (!head) {
        return block('Blocked: `gh pr create` needs an explicit `--head <branch>`.');
    }
    return null;
}

// ---------------------------------------------------------------------------
// git (the option, config and environment rules are in shell-reader.mjs)
// ---------------------------------------------------------------------------

// git's global options that take their value as the next word. Both walks
// that look for the subcommand (checkGit and gitSubcommand) skip that word, so
// `git --attr-source X push` is read as `push`, not `X` (#297). Keep one list
// so an addition reaches both. `--super-prefix` is gone from git 2.42+, but
// older git still reads it this way. checkGit refuses `--shallow-file` before
// the walk reaches it; it is listed so gitSubcommand reads past it too.
const GIT_GLOBAL_OPTIONS_WITH_VALUE = [
    '-C', '-c', '--git-dir', '--work-tree', '--namespace', '--config-env', '--attr-source', '--super-prefix',
    '--shallow-file',
];

// `safe.*` git config keys. The settings env sets safe.bareRepository=explicit
// so git will not use a bare repository a branch planted in the working tree;
// `-c safe.bareRepository=all` (or `--config-env` naming a variable that holds
// `all`) sets the same key at the same level, the later value wins, and the
// planted repository's config, with its diff textconv program, runs under an
// allow-listed `git log -p`. git reads section and key names in any case.
const SAFE_GIT_CONFIG = /^safe\./i;
// Global options that name the repository or the files git works on. With
// safe.bareRepository=explicit a bare repository is still used when it is
// named, so `git --git-dir=evil log -p` loads the config a branch planted in
// `evil`; `--bare` is `--git-dir=.`, and `--work-tree` makes git read tracked
// paths from another directory.
const GIT_NAMED_REPO_OPTION = /^--(?:git-dir|work-tree)(?:=|$)|^--bare$/;

// .claude/settings.json sets safe.bareRepository=explicit through
// GIT_CONFIG_COUNT / GIT_CONFIG_KEY_0 / GIT_CONFIG_VALUE_0. Removing any of
// them (`unset`, `env -u`) puts git back on its default, and a committed bare
// repository's diff.*.textconv runs again. A name is refused when it contains
// GIT_CONFIG, and so is any word bash rewrites before unset or env sees it
// (`${!GIT_CONFIG@}`, `$v`, a glob): only a plain word of letters, digits,
// `_` and `-` (a name or an option) passes.
function removesSettingsEnv(name) {
    return name.includes('GIT_CONFIG') || /[^\w-]/.test(name);
}

function blockSettingsEnvRemoval(what) {
    return block(
        `Blocked: \`${what}\` can remove the GIT_CONFIG_* settings env in .claude/settings.json that stops a ` +
            'committed repository folder from running a program. Leave it set.'
    );
}

// A bare `GIT_CONFIG_COUNT=0` statement, or `declare GIT_CONFIG_VALUE_0=all`,
// changes the value and keeps the variable exported, so git reads the new
// value: the same effect as removing it.
function blockSettingsEnvOverwrite(what) {
    return block(
        `Blocked: \`${what}\` overwrites the GIT_CONFIG_* settings env in .claude/settings.json that stops a ` +
            'committed repository folder from running a program; the variable stays exported, so git reads the ' +
            'new value. Leave it set.'
    );
}

// HOME and XDG_CONFIG_HOME pick the folder git reads its global config from
// (`$HOME/.gitconfig`, `$XDG_CONFIG_HOME/git/config`), and the GIT_CONFIG_*
// settings env replaces neither file: `HOME=planted git diff` runs a
// diff.external that a branch committed in planted/.gitconfig. PATH picks the
// file named git that the shell runs: `PATH=planted:$PATH git log` runs a
// planted/git. All three are always exported, so a statement of its own
// (`HOME=planted; git log -p`) reaches every later command too. A key `NAME+`
// is the `NAME+=value` append form. LD_*, BASH_ENV, SHELLOPTS and PS4 make a
// program that is run later load a library or run a file or substitution, so
// they are refused in the same places.
const CONFIG_REACH_ENV = /^(HOME|XDG_CONFIG_HOME|PATH|BASH_ENV|SHELLOPTS|PS4|LD_[A-Za-z0-9_]*)\+?$/;

function blockConfigReach(what) {
    return block(
        `Blocked: \`${what}\` changes where git reads its global config (HOME, XDG_CONFIG_HOME) or which ` +
            'program runs as git (PATH), so a folder a branch committed can make git run a program. LD_*, ' +
            'BASH_ENV, SHELLOPTS and PS4 likewise make git, bats or another program load or run code. ' +
            'Run commands with the environment you already have.'
    );
}

// A name assigned by something other than a NAME=value word has the effect of
// that statement, so it gets the same refusal.
function checkAssigned(name, what) {
    const base = variableName(name);
    if (base.includes('GIT_CONFIG')) return blockSettingsEnvOverwrite(what);
    if (SHELLCHECK_ENV.test(base)) return blockShellcheckEnv(what);
    return CONFIG_REACH_ENV.test(base) ? blockConfigReach(what) : null;
}

// shellcheck splits SHELLCHECK_OPTS and puts it in front of its own arguments,
// operands included, so `SHELLCHECK_OPTS=-a shellcheck -x - <<<'source ./.env'`
// prints .env back and `SHELLCHECK_OPTS=./.env shellcheck x.sh` lints .env,
// while the command line names neither. The shell keeps a set variable for
// later calls, so an assignment is refused wherever it stands, whatever its value.
const SHELLCHECK_ENV = /^SHELLCHECK_OPTS\+?$/;

function blockShellcheckEnv(what) {
    return block(
        `Blocked: \`${what}\` sets SHELLCHECK_OPTS, which shellcheck reads as extra options and file operands ` +
            'that its command line does not show (`-a` prints every line of a file a script sources, a secret file ' +
            'included). Give shellcheck its options on its own command line.'
    );
}

// shellcheck's short options that take a value: the rest of a cluster is that value (`-sa` is `-s a`).
const SHELLCHECK_VALUE_LETTERS = 'iefoPsSWC';

/**
 * S1: whether a shellcheck word turns on --check-sourced (`-a`), which makes
 * shellcheck report on every file a script sources, quoting each line. The
 * sourcing script can be a here-string (`shellcheck -x -a - <<<'source ./.env'`),
 * so no operand names the file it prints. shellcheck takes any unambiguous
 * prefix of a long option, and `--ch` already is one.
 */
function turnsOnCheckSourced(word) {
    if (word.startsWith('--')) {
        const name = word.split('=')[0];
        return name.length >= 4 && '--check-sourced'.startsWith(name);
    }
    if (!word.startsWith('-') || word === '-') return false;
    for (const ch of word.slice(1)) {
        if (ch === 'a') return true;
        if (SHELLCHECK_VALUE_LETTERS.includes(ch)) return false;
    }
    return false;
}

function checkCheckSourced(args) {
    const word = args.find(turnsOnCheckSourced);
    if (word === undefined) return null;
    return block(
        `Blocked: \`shellcheck ${word}\` turns on --check-sourced, which reports on every file a script sources and ` +
            'quotes its lines, so a script that sources .env or a file in the home folder prints it back. ' +
            'Run shellcheck without -a; -x on its own prints nothing from a sourced file.'
    );
}

/** `n`, `n+` and `n[0]` all assign the variable n. */
function variableName(word) {
    const open = word.indexOf('[');
    return open === -1 ? word.replace(/\+$/, '') : word.slice(0, open);
}

const ARITHMETIC_NAME = /(?<![A-Za-z0-9_])[A-Za-z_][A-Za-z0-9_]*/g;

/**
 * The refusal for a name inside the `[...]` that opens at `from` in `text`, or null.
 * A subscript is arithmetic, so `a[HOME=1]` assigns HOME.
 */
function subscriptRefusal(text, from, what) {
    for (const name of text.slice(from, closeDelimiter(text, from, '[', ']')).match(ARITHMETIC_NAME) ?? []) {
        const r = checkAssigned(name, what);
        if (r) return r;
    }
    return null;
}

// A name that an arithmetic expression would assign: `NAME=`, `NAME+=` and the
// other `op=` forms (not `==`), `NAME[sub]=`, `NAME++`, `++NAME` and the `--` forms.
const ARITHMETIC_TARGET =
    /(?<![A-Za-z0-9_])([A-Za-z_][A-Za-z0-9_]*)\s*(?:\[[^\]]*\]\s*)?(?:\+\+|--|(?:<<|>>|[-+*/%&^|])?=(?!=))|(?:\+\+|--)\s*([A-Za-z_][A-Za-z0-9_]*)/g;

/** The variables `wait -p NAME` assigns, also spelled `-pNAME` or `-fnp NAME`. */
function waitAssigns(args) {
    const names = [];
    for (let i = 0; i < args.length && args[i].startsWith('-') && args[i] !== '--'; i++) {
        const p = args[i].indexOf('p');
        if (p === -1) continue;
        const name = args[i].slice(p + 1) || args[++i];
        if (name !== undefined) names.push(name);
    }
    return names;
}

// The names a builtin assigns. An option (`read -r`) or its value (`read -n 3`)
// is looked at as if it were a name; only one spelled like a watched name is
// refused for it.
// `let` words are arithmetic, so every name in them counts.
function assignedNames(cmd, args) {
    if (['read', 'mapfile', 'readarray', 'getopts'].includes(cmd)) return args;
    if (cmd === 'printf' && args[0]?.startsWith('-v')) return [args[0].length > 2 ? args[0].slice(2) : (args[1] ?? '')];
    if (cmd === 'let') return args.flatMap((a) => a.match(ARITHMETIC_NAME) ?? []);
    if (cmd === 'for' || cmd === 'select') return args.slice(0, 1);
    if (cmd === 'wait') return waitAssigns(args);
    return [];
}

// The index of the bracket that closes the one opened just before `j`, or the end of the text.
function closeDelimiter(text, j, open, close) {
    // each call can scan to the end of the text, and a line can hold many unclosed brackets
    spend();
    let depth = 1;
    for (; j < text.length; j++) {
        if (text[j] === open) depth++;
        else if (text[j] === close && --depth === 0) return j;
    }
    return text.length;
}

// The `${` and parameter of an expansion: a name, a positional or a special
// parameter, with an optional `!` or `#` in front.
const EXPANDED_PARAMETER = /\$\{(?:[!#](?=[A-Za-z0-9_@*?$#!-]))?(?:[A-Za-z_][A-Za-z0-9_]*|[0-9]+|[@*?$#!-])/y;

/**
 * Where the offset of `${name:offset}` or `${name:offset:length}` starts, for
 * the `${` at `i`, or -1. Both are arithmetic, also inside double quotes, so
 * `${x:HOME=1}` assigns HOME. `:-`, `:=`, `:+` and `:?` are default-value forms
 * whose word is not arithmetic.
 */
function substringOffset(text, i) {
    EXPANDED_PARAMETER.lastIndex = i;
    if (!EXPANDED_PARAMETER.test(text)) return -1;
    let j = EXPANDED_PARAMETER.lastIndex;
    if (text[j] === '[') j = closeDelimiter(text, j + 1, '[', ']') + 1;
    return text[j] === ':' && !'-=+?'.includes(text[j + 1]) ? j + 1 : -1;
}

// `(( PATH = 1 ))` and `: $(( HOME = 1 ))` assign as `let PATH=1` does. The
// reader splits the parens off and leaves the plain words `PATH = 1`, so the
// expression is read here from the command line: every whole name between `((`
// and the paren that closes them counts as assigned. A name that is only read
// counts too, which only refuses more. Single-quoted text and quoted heredoc
// bodies are data, and inside double quotes only `$((` is arithmetic. A single
// `(` opens a subshell, so `( echo PATH )` names nothing. The legacy
// `$[ HOME = 1 ]`, the offset and length of a substring (`${x:HOME=1}`,
// `${x:0:HOME=1}`) and the subscript of an element (`${a[HOME=1]}`) are
// arithmetic too, also inside double quotes.
function arithmeticNames(input) {
    const names = [];
    walkExpanded(input, (text, i, inDouble) => {
        // read on after `$[` and `${`, so one nested inside is found too
        if (text[i] === '$' && text[i + 1] === '[') {
            names.push(...(text.slice(i + 2, closeDelimiter(text, i + 2, '[', ']')).match(ARITHMETIC_NAME) ?? []));
            return undefined;
        }
        if (text[i] === '$' && text[i + 1] === '{') {
            // the subscript of `${a[HOME=1]}` is arithmetic too
            EXPANDED_PARAMETER.lastIndex = i;
            if (EXPANDED_PARAMETER.test(text) && text[EXPANDED_PARAMETER.lastIndex] === '[') {
                const open = EXPANDED_PARAMETER.lastIndex + 1;
                names.push(...(text.slice(open, closeDelimiter(text, open, '[', ']')).match(ARITHMETIC_NAME) ?? []));
            }
            const offset = substringOffset(text, i);
            if (offset !== -1) {
                names.push(...(text.slice(offset, closeDelimiter(text, i + 2, '{', '}')).match(ARITHMETIC_NAME) ?? []));
            }
            return undefined;
        }
        if (text[i] !== '('|| text[i + 1] !== '(' || (inDouble && text[i - 1] !== '$')) return undefined;
        const end = closeParen(text, i + 1);
        names.push(...(text.slice(i + 2, end).match(ARITHMETIC_NAME) ?? []));
        return end;
    });
    return names;
}

// Every value given to an integer variable (`declare -i n`) is arithmetic, so
// `declare -i n=HOME=1` and `declare -i n; n=HOME=5` assign HOME. The names are
// collected from the whole line first and every `name=value` word for one is
// read wherever it stands, so the order the line runs in does not matter. A
// substitution is checked with the outer line's state, so it sees those names.
// Bash's own integer variables need no declare: `OPTIND=HOME=5` assigns HOME.
const BUILTIN_INTEGERS = ['HISTCMD', 'OPTIND', 'RANDOM', 'SRANDOM'];
const DECLARERS = new Set(['declare', 'typeset', 'local']);
// builtins that also give a name an attribute and a value (`readonly -a a=...`, `export -a a=...`)
const ATTRIBUTE_BUILTINS = new Set([...DECLARERS, 'readonly', 'export']);

function integerNames(segments, outer = BUILTIN_INTEGERS) {
    const names = new Set(outer);
    for (const words of segments) {
        const at = words.findIndex((x) => DECLARERS.has(x));
        if (at === -1) continue;
        const args = words.slice(at + 1);
        if (!args.some((a) => /^-[a-zA-Z]*i/.test(a))) continue;
        for (const a of args) {
            if (a.startsWith('-') || a.startsWith('+')) continue;
            const eq = a.indexOf('=');
            names.add(variableName(eq === -1 ? a : a.slice(0, eq)));
        }
    }
    return names;
}

// `declare -n r=HOME` makes r a reference, and `for r in HOME` then points it at
// each word in turn, so a later `r=/tmp` changes HOME. The names are collected
// from the whole line, as the integer names are.
function namerefNames(segments, outer = []) {
    const names = new Set(outer);
    for (const words of segments) {
        const at = words.findIndex((x) => DECLARERS.has(x));
        if (at === -1) continue;
        const args = words.slice(at + 1);
        if (!args.some((a) => /^-[a-zA-Z]*n/.test(a))) continue;
        for (const a of args) {
            if (!a.startsWith('-') && !a.startsWith('+')) names.add(a.split('=', 1)[0]);
        }
    }
    return names;
}

/** Whether `for NAME` may retarget a nameref; a declared name the shell rewrites may be any name. */
function loopsOverNameref(name, namerefs) {
    return namerefs.has(name) || [...namerefs].some((declared) => /[$`*?[{]/.test(declared));
}

/** The options of declare and its like: bash reads none after the first name or `--`. */
function leadingOptions(args) {
    const end = args.findIndex((a) => a === '--' || !/^[-+]/.test(a));
    return end === -1 ? args : args.slice(0, end);
}

// Builtins that assign a variable from input the hook does not read as a
// `name=value` word, and the variable each assigns without naming it.
const INPUT_ASSIGNERS = new Map([
    ['read', 'REPLY'],
    ['mapfile', 'MAPFILE'],
    ['readarray', 'MAPFILE'],
    ['printf', null],
    ['for', null],
    ['select', 'REPLY'],
    ['getopts', 'OPTARG'],
]);

/** The first integer variable these words fill from input, or undefined. */
function filledInteger(words, integers) {
    const at = words.findIndex((x) => INPUT_ASSIGNERS.has(basename(x)));
    if (at === -1) return undefined;
    const cmd = basename(words[at]);
    let operands = words.slice(at + 1);
    if (cmd === 'for' || cmd === 'select') operands = operands.slice(0, 1);
    if (cmd === 'printf') {
        if (!operands[0]?.startsWith('-v')) return undefined;
        operands = [operands[0] === '-v' ? (operands[1] ?? '') : operands[0].slice(2)];
    }
    // `read -an` attaches the array name to its option
    const names = operands.map((a) => variableName(a.replace(/^-[a-zA-Z]*?a(?=.)/, '')));
    return [...names, INPUT_ASSIGNERS.get(cmd)].find((name) => integers.has(name));
}

/**
 * The names `${name=word}` and `${name:=word}` assign when name is unset (or, with the colon, empty).
 * Single-quoted text is data and is skipped.
 */
function defaultedNames(command) {
    const names = [];
    const assigning = /\$\{([A-Za-z_][A-Za-z0-9_]*)(?:\[[^\]]*\])?:?=/y;
    walkExpanded(command, (text, i) => {
        assigning.lastIndex = i;
        const m = assigning.exec(text);
        if (m) names.push(m[1]);
        return undefined;
    });
    return names;
}

/** The first integer variable a `${name=word}` or `${name:=word}` assigns, or undefined. */
function defaultedInteger(command, integers) {
    const text = command.replace(/\\\n/g, '');
    for (const m of text.matchAll(/\$\{(!?)([A-Za-z_][A-Za-z0-9_]*)/g)) {
        let j = m.index + m[0].length;
        if (text[j] === '[') j = closeDelimiter(text, j + 1, '[', ']') + 1;
        if (text[j] === ':') j++;
        // `${!r:=x}` assigns whatever r names, which may be an integer variable
        if (text[j] === '=' && (m[1] || integers.has(m[2]))) return m[2];
    }
    return undefined;
}

function blockIntegerInput(what) {
    return block(
        `Blocked: \`${what}\` may give an integer variable (\`declare -i\`) a value this hook cannot read, ` +
            'and bash evaluates it as arithmetic, which can assign any variable. Use a variable without -i.'
    );
}

function blockCompoundInput(what) {
    return block(
        `Blocked: \`${what}\` gives an array a compound value this hook cannot read, ` +
            'and bash evaluates the subscript of each element as arithmetic, which can assign any variable ' +
            '(where git reads its global config, for one). Fill the array with a literal list instead.'
    );
}

/**
 * True for the words before a value when they declare an array: `declare -a`, `local -A`,
 * `typeset -a`, `readonly -a` and `export -a`, also in a cluster such as `-ar`.
 */
function arrayDeclaration(before) {
    const at = before.findIndex((w) => ATTRIBUTE_BUILTINS.has(w));
    return at !== -1 && leadingOptions(before.slice(at + 1)).some((w) => /^-[A-Za-z]*[aA]/.test(w));
}

/**
 * Whether the line may make `name` an array before a later `declare name=$x`
 * reads `$x` as a compound list. Every spelling that could is counted, which
 * only refuses more: `name` followed by `[` or `=(` (`a[0]=1`,
 * `a=()`, `printf -va[0]`, `read a[0]`), any word holding it after `read`,
 * `mapfile` or `readarray` (`read -aarr`), and a name in a `-a`/`-A` declaration.
 */
function mayBeArray(name, command, segments) {
    // `name` is a plain identifier here, so it needs no escaping; it may follow an option (`-va[0]`)
    if (new RegExp(`(?:(?<![A-Za-z0-9_])|(?<=-[A-Za-z]*))${name}(?:\\[|\\+?=\\()`).test(command)) return true;
    for (const words of segments) {
        const at = words.findIndex((w) => ['read', 'mapfile', 'readarray'].includes(basename(w)));
        if (at !== -1 && words.slice(at + 1).some((w) => w.includes(name))) return true;
        const declarer = words.findIndex((w) => ATTRIBUTE_BUILTINS.has(w));
        if (declarer !== -1 && arrayDeclaration(words)) {
            if (words.slice(declarer + 1).some((w) => variableName(w.split('=', 1)[0]) === name)) return true;
        }
    }
    return false;
}

// Inside `[[ ]]` both sides of -eq, -ne, -lt, -le, -gt and -ge are arithmetic,
// so `[[ x=HOME=1 -eq 1 ]]` assigns HOME. The reader ends a segment at `&&`,
// `||` and parens, so the words next to the operator are read on any line that
// holds `[[`; every name in them counts, which only refuses more.
const NUMBER_TEST = /^-(?:eq|ne|lt|le|gt|ge)$/;

// A descriptor variable (`exec {HOME}>/dev/null`, `: {PATH}<<<x`) is assigned
// the number of the descriptor bash opens, and its subscript is arithmetic.
// The reader keeps `{NAME}` as a word of its own; one that is not before a
// redirection is plain text, and refusing it only refuses more.
const DESCRIPTOR_VARIABLE = /^\{([A-Za-z_][A-Za-z0-9_]*)(?:\[([\s\S]*)\])?\}$/;

/**
 * The refusal for an integer variable's value, an integer test, an array
 * element 0, a subscript, a value that holds an assigning expression, an
 * array filled from an expansion or a descriptor variable that git would see,
 * or null.
 */
function assignedArithmeticRefusal(command, segments, integers) {
    const unread = [...integers].find((name) => /[$`]/.test(name));
    if (unread !== undefined) return blockIntegerInput(`declare -i ${unread}`);
    const defaulted = defaultedInteger(command, integers);
    if (defaulted !== undefined) return blockIntegerInput(`\${${defaulted}:=...}`);
    const tests = command.includes('[[');
    for (const words of segments) {
        const filled = filledInteger(words, integers);
        if (filled !== undefined) return blockIntegerInput(words.join(' '));
        for (let k = 0; k < words.length; k++) {
            spend();
            const word = words[k];
            // `name=value`, `name+=value` or `name[sub]=value`
            const assigned = /^([A-Za-z_][A-Za-z0-9_]*)(?=[+=[])/.exec(word);
            const eq = !assigned ? -1 : isAssignment(word) ? word.indexOf('=') : word.search(/(?<=\]\+?)=/);
            if (eq > 0 && integers.has(assigned[1])) {
                const value = word.slice(eq + 1);
                // a value with an expansion, or an empty one that may open a `(...)` list, cannot be read here
                if (value === '' || /[$`]/.test(value)) return blockIntegerInput(word);
                for (const name of value.match(ARITHMETIC_NAME) ?? []) {
                    const r = checkAssigned(name, word);
                    if (r) return r;
                }
            }
            // `PATH[0]=10` assigns element 0, which is PATH itself; the reader does not
            // take a word with a subscript before its `=` as an assignment.
            const element = /^([A-Za-z_][A-Za-z0-9_]*)\[/.exec(word);
            if (element && /\]\+?=/.test(word)) {
                const r = checkAssigned(element[1], word);
                if (r) return r;
            }
            // The subscript of `a[HOME=1]=x`, `read a[HOME=1]` or `[[ -v a[HOME=1] ]]` is
            // arithmetic, so it assigns HOME. A subscript with spaces spans several words.
            if (element) {
                const text = word.includes(']') ? word : words.slice(k).join(' ');
                const r = subscriptRefusal(text, element[0].length, word);
                if (r) return r;
            }
            // The `[sub]=value` elements of `a=([HOME=1]=x)`, `a+=(...)` and `declare -a a=(...)`:
            // the reader ends the segment at the `(`, so each element is a word of its own.
            if (/^\[[^[]/.test(word) || word === '[') {
                const text = words.slice(k).join(' ');
                const close = closeDelimiter(text, 1, '[', ']');
                if (/^\+?=/.test(text.slice(close + 1))) {
                    const r = subscriptRefusal(text, 1, word);
                    if (r) return r;
                }
            }
            if (eq > 0) {
                const value = word.slice(eq + 1);
                // A value bash may later read as arithmetic: `i=HOME=1; : $((i))`, `${a[i]}` and
                // `a[i]=y` all assign HOME, and so does a quoted compound list such as
                // `declare -a a='([HOME=1]=x)'`. A value that would assign a watched name is refused.
                for (const m of value.matchAll(ARITHMETIC_TARGET)) {
                    const r = checkAssigned(m[1] ?? m[2], word);
                    if (r) return r;
                }
                // `declare -a a=$(cat f)`: the value of an array's declaration is read as a
                // compound list, and one from an expansion may hold `[HOME=1]=x`. The same holds
                // for `readonly -a`, `export -a` and redeclaring a name the line may make an array.
                const before = words.slice(0, k);
                if (/[$`]/.test(value) && before.some((w) => ATTRIBUTE_BUILTINS.has(w))) {
                    if (arrayDeclaration(before) || mayBeArray(assigned[1], command, segments)) {
                        return blockCompoundInput(word);
                    }
                }
            }
            if (tests && NUMBER_TEST.test(word)) {
                for (const side of [words[k - 1], words[k + 1]]) {
                    for (const name of side?.match(ARITHMETIC_NAME) ?? []) {
                        const r = checkAssigned(name, `[[ ${side} ${word} ]]`);
                        if (r) return r;
                    }
                }
            }
            const fd = DESCRIPTOR_VARIABLE.exec(word);
            if (fd) {
                for (const name of [fd[1], ...(fd[2]?.match(ARITHMETIC_NAME) ?? [])]) {
                    const r = checkAssigned(name, word);
                    if (r) return r;
                }
            }
        }
    }
    return null;
}

// `ln` makes or replaces a link before a later `cd` or `git -C` on the same line
// follows it (`ln -s /tmp t && cd t`), so the folder the hook finds on disk is
// not the one the shell enters. `mv` and `cp` do the same with a committed link
// (`mv out tests && cd tests`, `rm -rf tests && cp -P out tests`). On a line that
// mentions any of them every cd, pushd, popd and `git -C` counts as leaving the
// checkout. The raw text is read with quotes, backslashes and `$` removed, and
// the words by their base name and each brace form (`/bin/ln`, `l{n,}`); a word
// with too many brace forms to list counts as naming one.
const MENTIONS_LINKER = /(?:^|[^\w.+-])(?:ln|mv|cp)(?:$|[^\w.+-])/;
const LINKERS = new Set(['ln', 'mv', 'cp']);

function mentionsLink(command, segments) {
    if (MENTIONS_LINKER.test(command.replace(/\\\n/g, '').replace(/[$"'\\]/g, ''))) return true;
    return segments.some((words) => words.some((w) => (braceForms(w) ?? ['ln']).some((f) => LINKERS.has(basename(f)))));
}

const LINKING_HINT =
    ' This line also runs ln, mv or cp, which can turn a folder into a link out of the checkout: run those in a call of their own.';

/** Whether git's global options before the subcommand include `-C`. */
function gitChangesFolder(args) {
    for (let i = 0; i < args.length && args[i].startsWith('-'); i += GIT_GLOBAL_OPTIONS_WITH_VALUE.includes(args[i]) ? 2 : 1) {
        if (args[i] === '-C' || /^-C./.test(args[i])) return true;
    }
    return false;
}

// A git operand that starts with the home folder, spelled `$HOME`, `${HOME}` or `~`
// (also as the value of a long option, `--file=$HOME/x`). Any word starting with
// `~` counts: bash expands `~name` to that user's home folder and `~-` to the
// previous folder. `${HOME:-x}` and `${HOME%/}` expand to it too; `$HOME_DIR` is
// another variable. `$PWD`, `$OLDPWD` and `$TMPDIR` expand to absolute paths,
// or to nothing (`/x` when unset), so `"$PWD/../x"` climbs out of the checkout
// while it reads like a path inside it.
const HOME_OPERAND = /^(?:--[\w-]+=)?(?:\$\{?(?:HOME|PWD|OLDPWD|TMPDIR)(?![A-Za-z0-9_])|~)/;

function checkGit(args, inlineEnv = {}, exported = {}) {
    // Walk global options to find the subcommand, vetting `-c key=value`.
    let i = 0;
    let namedRepoOption = null;
    while (i < args.length && args[i].startsWith('-')) {
        const a = args[i];
        let configKey = null;
        if (a === '-c' || a === '--config-env') configKey = (args[i + 1] ?? '').split('=')[0];
        else if (a.startsWith('--config-env=')) configKey = a.slice(13).split('=')[0];
        else if (a.startsWith('-c') && !a.startsWith('--')) configKey = a.slice(2).split('=')[0]; // -ckey=value
        if (GIT_NAMED_REPO_OPTION.test(a)) namedRepoOption ??= a;
        if (configKey !== null && SAFE_GIT_CONFIG.test(configKey)) {
            return block(
                `Blocked: \`git ${a} ${configKey}=...\` changes git's safe.* settings, which keep git out of a bare repository a branch planted. ` +
                    'Leave safe.bareRepository at the value in .claude/settings.json.'
            );
        }
        if (configKey !== null && RISKY_GIT_CONFIG.test(configKey)) {
            return block(`Blocked: \`git ${a} ${configKey}=...\` could redirect pushes or credentials.`);
        }
        if (configKey !== null && EXEC_GIT_CONFIG.test(configKey)) {
            return block(`Blocked: \`git ${a} ${configKey}=...\` makes git run a program or read other config.`);
        }
        if (a.startsWith('--exec-path=')) {
            return block('Blocked: `git --exec-path=DIR` runs git commands from another directory.');
        }
        // `git --shallow-file FILE` reads FILE, a path the index need not hold,
        // and prints its first line when it is not a list of commits
        // (`--shallow-file .env`). Ordinary work never needs it.
        if (a === '--shallow-file' || a.startsWith('--shallow-file=')) {
            return block('Blocked: `git --shallow-file FILE` makes git read FILE and can print its first line.');
        }
        i += GIT_GLOBAL_OPTIONS_WITH_VALUE.includes(a) ? 2 : 1;
    }
    const sub = args[i];
    const rest = args.slice(i + 1);

    const env = { ...exported, ...inlineEnv };
    if (sub === 'push') {
        const pushKey = Object.keys(env).find((k) => /^(GIT_CONFIG_|GIT_SSH)/i.test(k));
        if (pushKey) return block(`Blocked: \`git push\` with ${pushKey}= could redirect the push.`);
    }
    const envKey = riskyEnv(env);
    if (envKey) {
        return block(
            `Blocked: \`git\` with ${envKey} set; it can make git run a program, write a file or read another repository/config. ` +
                'Only GIT_AUTHOR_*/GIT_COMMITTER_* identity and PAGER/GIT_PAGER/GIT_EDITOR=cat|true are allowed.'
        );
    }
    const refused = args.find((a) => REFUSED_GIT_OPTION.test(a)) ?? (sub === 'grep' ? rest.find((a) => /^-[a-zA-Z]*O/.test(a)) : undefined);
    if (refused !== undefined) {
        return block(
            `Blocked: \`git ${sub ?? ''} ${refused}\` writes a file, reads outside the repository or runs a program. ` +
                'Read the output on stdout instead (pipe it, or use the Write tool to save it).'
        );
    }
    if (GIT_UPLOAD_PACK_SUBCOMMANDS.has(sub)) {
        const program = rest.find(
            (a) =>
                GIT_UPLOAD_PACK_OPTION.test(a) ||
                ((sub === 'ls-remote' || sub === 'archive') && GIT_EXEC_OPTION.test(a)) ||
                ((sub === 'clone' || sub === 'ls-remote') && GIT_SHORT_UPLOAD_PACK.test(a))
        );
        if (program !== undefined) {
            return block(
                `Blocked: \`git ${sub} ${program}\` runs the program it names (--upload-pack, --exec, clone/ls-remote -u). ` +
                    'Use plain `git fetch [remote]`.'
            );
        }
    }
    // The subcommand's own rules answer first, so a push through --git-dir
    // still gets its force-push reason; a named repository is refused after.
    const verdict =
        sub === 'push' ? checkGitPush(rest) :
        sub === 'remote' ? checkGitRemote(rest) :
        sub === 'config' ? checkGitConfig(rest) :
        null;
    if (verdict) return verdict;
    if (namedRepoOption !== null) {
        return block(
            `Blocked: \`git ${namedRepoOption} ...\` points git at a named repository or work tree. ` +
                'A bare repository a branch planted is used when it is named, and its config can run a program. ' +
                'Run git from the checkout without --git-dir, --bare or --work-tree.'
        );
    }
    return null;
}

/** Writes to push-redirecting config keys (`git config remote.origin.url ...`). */
function checkGitConfig(rest) {
    // Only flags that pick a read mode. --show-origin/--show-scope are display
    // modifiers: `git config --show-scope remote.origin.url URL` still writes.
    const readOnly = ['--get', '--get-all', '--get-regexp', '--get-urlmatch', '--list', '-l'];
    if (rest.some((a) => readOnly.includes(a))) return null;

    // Collect positionals, skipping the values of options that take one
    // (`git config -f .git/config remote.origin.url <url>`).
    const valueFlags = ['-f', '--file', '--blob', '--type', '--default', '--comment', '--value', '--url'];
    const positionals = [];
    for (let k = 0; k < rest.length; k++) {
        const a = rest[k];
        if (valueFlags.includes(a)) k++;
        else if (!a.startsWith('-')) positionals.push(a);
    }

    // Modern syntax: `git config set|unset|replace-all|... <key> [value]`.
    const verbs = ['set', 'unset', 'replace-all', 'add', 'rename-section', 'remove-section', 'edit'];
    const readVerbs = ['get', 'list'];
    let modifies = false;
    const verbRenames = positionals[0] === 'rename-section';
    if (positionals.length && readVerbs.includes(positionals[0])) return null;
    if (positionals.length && verbs.includes(positionals[0])) {
        if (positionals[0] === 'edit') {
            return block('Blocked: `git config edit` could redirect pushes or credentials.');
        }
        positionals.shift();
        modifies = true;
    }
    const key = positionals[0];
    // Legacy syntax: a write is `key value`, or --unset/--add/--replace-all/section edits.
    modifies =
        modifies ||
        positionals.length > 1 ||
        rest.some((a) => /^--(unset|unset-all|add|replace-all|remove-section|rename-section)$/.test(a));
    if (key !== undefined && RISKY_GIT_CONFIG.test(key) && modifies) {
        return block(`Blocked: \`git config ${key}\` write could redirect pushes or credentials.`);
    }
    // Section renames move settings between names: check both the old and the new
    // section (`git config rename-section foo remote.origin` adopts foo.pushurl).
    const renames = verbRenames || rest.includes('--rename-section');
    if (renames && positionals.some((p) => RISKY_GIT_CONFIG.test(`${p}.x`))) {
        return block('Blocked: `git config rename-section` involving a remote/url/credential section could redirect pushes.');
    }
    if (rest.includes('--edit') || rest.includes('-e')) {
        return block('Blocked: `git config --edit` could redirect pushes or credentials.');
    }
    return null;
}

// Long `git push` options that force, mirror, delete or redirect. git accepts any
// unambiguous abbreviation of a long option (`--force-w`, `--del`, `--mirr`), so a
// word that is a prefix of one of these is refused, not just the full spelling.
const PUSH_DANGER = [
    ['--force', 'force push'],
    ['--force-with-lease', 'force push'],
    ['--force-if-includes', 'force push'],
    ['--mirror', '`git push --mirror` overwrites the remote'],
    ['--delete', 'deleting remote refs'],
    ['--prune', 'deleting remote refs (--prune)'],
    ['--repo', '`git push --repo` redirects the push; name the remote `origin` instead'],
];

function checkGitPush(rest) {
    const positionals = [];
    for (let i = 0; i < rest.length; i++) {
        const a = rest[i];
        if (['-o', '--push-option', '--receive-pack', '--exec'].includes(a)) {
            i++;
            continue;
        }
        if (a.startsWith('--') && a.length > 2) {
            const name = a.split('=')[0];
            const hit = name.length >= 3 ? PUSH_DANGER.find(([full]) => full.startsWith(name)) : undefined;
            if (hit) return block(`Blocked: \`git push ${a}\`: ${hit[1]}.`);
        } else if (/^-[a-zA-Z]*f[a-zA-Z]*$/.test(a)) {
            return block('Blocked: force push (-f).');
        } else if (/^-[a-zA-Z]*d[a-zA-Z]*$/.test(a)) {
            return block('Blocked: `git push -d` deletes remote refs.');
        } else if (!a.startsWith('-')) positionals.push(a);
    }
    const [remote, ...refspecs] = positionals;
    if (remote === undefined) {
        return block('Blocked: `git push` without an explicit remote; use `git push origin <branch>`.');
    }
    if (remote !== 'origin') {
        const upstream = remote === 'upstream' || normalizeRepo(remote) === UPSTREAM || namesOtherRepo(remote);
        return block(
            upstream
                ? `Blocked: \`git push ${remote}\` targets the read-only upstream ${UPSTREAM} (or another repository); only \`origin\` (Danathar/akmods) may be pushed to.`
                : `Blocked: \`git push ${remote}\`; only the \`origin\` remote may be pushed to.`
        );
    }
    if (refspecs.some((r) => r.startsWith('+'))) {
        return block('Blocked: force push via "+" refspec.');
    }
    if (refspecs.some((r) => r.startsWith(':'))) {
        return block('Blocked: `git push origin :ref` deletes a remote ref.');
    }
    return null;
}

function checkGitRemote(rest) {
    const sub = rest[0];
    const flags = [];
    const plain = [];
    for (let k = 1; k < rest.length; k++) {
        const a = rest[k];
        if (a.startsWith('-')) {
            flags.push(a);
            if (['-t', '-m', '--track', '--master'].includes(a)) k++; // option takes a value
        } else plain.push(a);
    }
    const [name, url] = plain;
    const originHint =
        '`origin` is https://github.com/Danathar/akmods; it must not be removed, renamed or re-pointed.';

    // Anything that could remove, replace or re-point `origin` would defeat the
    // "push only to origin" rule (`git push origin` would then reach another repo).
    if (['remove', 'rm', 'rename'].includes(sub) && plain.includes('origin')) {
        return block(`Blocked: \`git remote ${sub}\` involving origin. ${originHint}`);
    }
    if (sub === 'add' && name === 'origin' && !isTarget(url ?? '')) {
        return block(`Blocked: \`git remote add origin\` with a URL that is not this repository. ${originHint}`);
    }
    if (sub !== 'set-url') return null;
    if (url === undefined) return null;
    const push = flags.includes('--push');
    if (push && url !== 'DISABLE' && !(name === 'origin' && isTarget(url))) {
        return block(
            `Blocked: \`git remote set-url --push ${name}\` to a real URL. ` +
                'Use `DISABLE`, or the Danathar/akmods URL for origin (the `upstream` remote, ublue-os/akmods, must never get a push URL).'
        );
    }
    if (name === 'origin' && !isTarget(url)) {
        return block(`Blocked: \`origin\` may only point at https://github.com/Danathar/akmods.`);
    }
    return null;
}

// ---------------------------------------------------------------------------
// node --test
// ---------------------------------------------------------------------------

// `node --test` is pre-approved in .claude/settings.json, but node options load
// and run any code (`--import`, `--require`/`-r`, `--loader`, a module
// `--test-reporter`, `--test-global-setup`, `--experimental-config-file`) or
// write files (`--test-reporter-destination=FILE`, `--cpu-prof-dir`,
// `--redirect-warnings`). In test mode only the test-runner options below are
// allowed; everything else, and any NODE_* variable such as NODE_OPTIONS, is
// refused. Value: null = any value, RegExp = the value must match.
const NODE_TEST_OPTIONS = {
    '--test': false,
    '--test-only': false,
    '--watch': false,
    '--test-force-exit': false,
    '--experimental-test-coverage': false,
    '--no-warnings': false,
    '--enable-source-maps': false,
    '--test-name-pattern': null,
    '--test-skip-pattern': null,
    '--test-coverage-include': null,
    '--test-coverage-exclude': null,
    '--test-concurrency': /^\d+$/,
    '--test-timeout': /^\d+$/,
    '--test-shard': /^\d+\/\d+$/,
    '--test-isolation': /^(process|none)$/,
    '--experimental-test-isolation': /^(process|none)$/,
    '--test-coverage-lines': /^\d+(\.\d+)?$/,
    '--test-coverage-branches': /^\d+(\.\d+)?$/,
    '--test-coverage-functions': /^\d+(\.\d+)?$/,
    '--test-reporter': /^(spec|tap|dot|junit|lcov)$/,
    '--test-reporter-destination': /^(stdout|stderr)$/,
};

function checkNode(cmd, args, env) {
    const envKey = Object.keys(env).find((k) => /^NODE_/.test(k) && !SAFE_ENV.has(k));
    if (envKey) {
        return block(`Blocked: \`${cmd}\` with ${envKey} set; NODE_OPTIONS and other NODE_* variables can load code or write files.`);
    }
    if (!args.includes('--test')) return null; // not the pre-approved test runner; Claude Code asks
    for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (!a.startsWith('-') || a === '-' || a === '--') continue; // test files / patterns
        const eq = a.indexOf('=');
        const name = eq === -1 ? a : a.slice(0, eq);
        const rule = Object.hasOwn(NODE_TEST_OPTIONS, name) ? NODE_TEST_OPTIONS[name] : undefined;
        let ok = rule !== undefined;
        if (ok && rule === false) ok = eq === -1;
        else if (ok) {
            const value = eq === -1 ? args[++i] : a.slice(eq + 1);
            ok = value !== undefined && (rule === null || rule.test(value));
        }
        if (!ok) {
            return block(
                `Blocked: \`${cmd} --test ... ${a}\`; only test-runner options (name/skip pattern, concurrency, timeout, shard, ` +
                    'isolation, coverage, --watch, --test-only, reporters spec|tap|dot|junit|lcov to stdout|stderr) are allowed. ' +
                    'Other node options can run code (--import, --require, --loader, module reporters) or write files.'
            );
        }
    }
    return null;
}

// ---------------------------------------------------------------------------
// Host-modifying commands (scripts, package managers, containers, signing)
// ---------------------------------------------------------------------------

const PRIVILEGE = new Set(['sudo', 'doas', 'pkexec', 'run0', 'su', 'runuser']);
const DNF = new Set(['dnf', 'dnf5', 'dnf-3', 'yum', 'microdnf']);
const CONTAINER_ENTER = new Set(['distrobox', 'distrobox-enter', 'distrobox-host-exec', 'toolbox']);
const CONTAINER_ENGINES = new Set(['podman', 'docker', 'nerdctl']);
// Words a wrapper (env, timeout, xargs, ...) can hide; we look through the wrapper to them.
const LOOKTHROUGH = new Set([
    'gh', 'git', 'node', 'nodejs', ...SHELLS, 'eval', 'source', 'rpm', 'rpm-ostree', 'bootc', 'pkcon', 'just', 'cosign',
    'skopeo', 'tee', 'cp', 'mv', 'install', 'ln', 'dd', 'openssl', 'truncate', 'actionlint', 'yq', 'bats', 'npx',
    ...PRIVILEGE, 'flatpak-spawn', ...DNF, ...CONTAINER_ENTER, ...CONTAINER_ENGINES,
    // They run a command from a string (watch, `flock FILE -c`) or after -exec (find).
    'watch', 'flock', 'find',
    // bwrap starts its command in the folder --chdir names, with an environment of its own.
    'bwrap',
]);

/**
 * Scripts that install packages, download kernels or build/sign images when
 * run: fetch-kernel.sh, everything under build_files/, and the tests/e2e
 * harness (it starts containers; CI runs it). Reading, linting (shellcheck)
 * and syntax-checking (`bash -n`) them is fine; executing them is not.
 */
function isHostScript(word) {
    const w = String(word);
    if (basename(w) === 'fetch-kernel.sh') return true;
    return /(^|\/)(build_files|tests\/e2e)\/.+\.sh$/.test(w);
}

/** True if a tokenized segment names a host-modifying script as an argument or reads it with `<`. */
function segmentReadsHostScript(seg) {
    return seg.some(isHostScript) || (seg.stdinFrom !== undefined && isHostScript(seg.stdinFrom));
}

/** True if a command line (a substitution body) reads or names a host-modifying script. */
function readsHostScript(commandLine) {
    return tokenize(commandLine).some(segmentReadsHostScript);
}

function blockHostScript(what) {
    return block(
        `Blocked: ${what} would execute a script that installs packages, downloads kernels or builds containers on this ` +
            'machine (fetch-kernel.sh, build_files/**, tests/e2e/**). Verify with shellcheck, `bash -n`, ' +
            '`npx --yes bats@1.11.1 tests/unit`; container/e2e runs happen in GitHub Actions on the pull request.'
    );
}

/** C1: a path-relative pre-approved command run after the working directory may have changed. */
function refuseMovedCwd(what) {
    return block(
        `Blocked: \`${what}\` after a directory change (cd, pushd, popd, env -C). just finds its justfile from the ` +
            'current directory, and the pre-approved `just`, `node --test` and bats forms name files relative to it, ' +
            'so from another directory they would evaluate or run that directory\'s code. A cd in an earlier call ' +
            'counts too: the shell keeps its directory. Run them from the checkout root (cd back to it first), with ' +
            'no cd/pushd/popd in the same command line.'
    );
}

/** C2: git after a directory change that may leave the checkout. */
function refuseLeftCheckout(what, linking = false) {
    return block(
        `Blocked: \`${what}\` after a directory change that may leave this checkout (cd or pushd to a path that is ` +
            'not a literal directory inside it, popd, env -C, git -C, chroot, nsenter, unshare --wd, find -execdir). ' +
            'Outside any repository `git diff` falls back to --no-index and reads plain files, and every operand ' +
            'check here reads paths against the checkout. Run git from the checkout, or cd only to a literal ' +
            'directory inside it (`cd tests`).' +
            (linking ? LINKING_HINT : '')
    );
}

// A directory spelled with no character the shell expands or splits: no `$`,
// backtick, `~`, glob, brace, quote leftover or space.
const LITERAL_DIR = /^[\w@%+=:,./-]+$/;

/**
 * C2: true when `dir`, read from `base`, is the checkout or a directory under
 * it. It must be a literal path with no `..` part that exists now; symlinks
 * are resolved, so a committed link that points out of the tree leaves it.
 */
function staysInCheckout(dir, base = ROOT) {
    if (!LITERAL_DIR.test(dir) || dir.startsWith('-') || dir.startsWith('+')) return false;
    if (dir.split('/').includes('..')) return false;
    let root;
    let real;
    try {
        root = realpathSync(ROOT);
        real = realpathSync(resolve(base, dir));
    } catch {
        return false;
    }
    const rel = relative(root, real);
    return rel === '' || (rel !== '..' && !rel.startsWith('../') && !rel.startsWith('/'));
}

/**
 * C2: for a segment that changesDirectory() reports, true unless it is cd or
 * pushd with one operand that stays in the checkout. `relativeOk` is false
 * when the directory the change starts from is not known to be the checkout
 * root (an earlier change in the line, or one around this command string),
 * and `cdpath` when bash may search CDPATH for a relative name.
 */
function dirChangeLeaves(words, relativeOk, cdpath) {
    let k = 0;
    while (k < words.length) {
        const x = words[k];
        if (x === 'function') k += 2;
        else if (isAssignment(x) || KEYWORDS.has(x) || WRAPPERS.has(basename(x)) || x.startsWith('-')) k++;
        else break;
    }
    // popd, eval, an expanded or wildcard name, a path to a program named cd.
    if (words[k] !== 'cd' && words[k] !== 'pushd') return true;
    const operands = words.slice(k + 1);
    if (operands.length !== 1) return true;
    const [dir] = operands;
    if (!dir.startsWith('/')) {
        if (!relativeOk) return true;
        if (cdpath && dir !== '.' && !dir.startsWith('./')) return true;
    }
    return !staysInCheckout(dir);
}

/**
 * C2: the first `git -C DIR` value that may leave the checkout, or null. Each
 * -C is read from the one before it, as git does; an empty value changes
 * nothing. After an earlier directory change only an absolute DIR can be read.
 */
function gitChdirLeaves(args, moved) {
    let base = ROOT;
    for (let i = 0; i < args.length && args[i].startsWith('-'); i++) {
        const a = args[i];
        if (a === '-C') {
            const dir = args[++i] ?? '';
            if (dir === '') continue;
            if ((moved && !dir.startsWith('/')) || !staysInCheckout(dir, base)) return dir;
            base = resolve(base, dir);
        } else if (/^-C./.test(a)) {
            return a.slice(2);
        } else if (GIT_GLOBAL_OPTIONS_WITH_VALUE.includes(a)) {
            i++;
        }
    }
    return null;
}

/** `distrobox enter`, `toolbox run|enter`: the real container, always refused; `distrobox-host-exec cmd`: cmd is analysed as running for real. */
function checkContainerEnter(cmd, args, state, words) {
    const sub = args.find((a) => !a.startsWith('-'));
    if (cmd === 'distrobox-enter' || (cmd === 'distrobox' && sub === 'enter') || (cmd === 'toolbox' && (sub === 'run' || sub === 'enter'))) {
        return block(`Blocked: \`${cmd}${sub ? ` ${sub}` : ''}\` enters the developer's real long-lived container (real rpm database, working sudo).`);
    }
    if (cmd !== 'distrobox-host-exec') return null; // other distrobox/toolbox subcommands (create, list, ephemeral, ...) run nothing of ours
    const at = args.findIndex((a) => !a.startsWith('-'));
    const inner = at === -1 ? [] : args.slice(at);
    if (!inner.length) {
        return block('Blocked: `distrobox-host-exec` with no command starts a shell on the host, which runs whatever reaches its stdin; name the command to run.');
    }
    return checkSegment(carryInput(words, inner), state);
}

const DNF_READ = ['list', 'info', 'search', 'repoquery', 'provides', 'whatprovides', 'check-update', 'check-upgrade', 'repolist', 'repoinfo', 'help'];

function checkDnf(cmd, args) {
    const { sub, rest } = firstWord(args, [
        '-c', '--config', '--installroot', '--releasever', '-x', '--exclude', '--repo', '--enablerepo',
        '--disablerepo', '--forcearch', '--destdir', '--downloaddir',
    ]);
    if (sub === undefined || DNF_READ.includes(sub)) return null;
    if ((sub === 'history' || sub === 'repo') && ['list', 'info'].includes(rest[0])) return null;
    return block(`Blocked: \`${cmd} ${sub}\` changes packages on this machine; only read-only queries (${DNF_READ.join(', ')}) are allowed.`);
}

function checkRpm(args) {
    const longs = args.filter((a) => a.startsWith('--'));
    const shorts = args.filter((a) => /^-[a-zA-Z]+$/.test(a));
    const writesLong = ['--install', '--upgrade', '--freshen', '--erase', '--reinstall', '--import', '--rebuilddb'];
    const queryLong = longs.some((l) => ['--query', '--verify', '--checksig'].includes(l));
    // -U/-F/-e change packages wherever they appear, even next to -q; -i is
    // "info" only when a query/verify/checksig flag is also present
    // (`rpm -qi`, `rpm -q -i`).
    const queryMode = queryLong || shorts.some((s) => /[qVK]/.test(s));
    const writes = shorts.some((s) => /[UFe]/.test(s) || (/i/.test(s) && !queryMode));
    if (longs.some((l) => writesLong.includes(l)) || writes) {
        return block('Blocked: `rpm` install/upgrade/erase modes change packages on this machine; query (-q), verify (-V) and checksig (-K) are fine.');
    }
    return null;
}


function checkImageTool(cmd, args) {
    const { sub } = firstWord(args, []);
    const readOnly = {
        'rpm-ostree': ['status', 'db', 'help'],
        bootc: ['status', 'help'],
        pkcon: ['search', 'resolve', 'what-provides', 'get-details', 'get-files', 'get-packages', 'get-updates', 'get-update-detail', 'repo-list', 'help'],
    }[cmd];
    if (sub === undefined || readOnly.includes(sub)) return null;
    return block(`Blocked: \`${cmd} ${sub}\` changes the booted image or installed packages; only ${readOnly.join('/')} are allowed.`);
}

// ---------------------------------------------------------------------------
// just: read-only evaluation only
// ---------------------------------------------------------------------------

// Every Justfile recipe here builds, downloads a kernel, pushes, or rewrites
// workflows, so a recipe may only be *named* under --dry-run. Fail closed:
// the six recipes in the task brief are called out, but any other recipe is
// refused too.
const JUST_NAMED_RECIPES = ['build', 'test', 'fetch-kernel', 'push', 'manifest', 'clean'];
const JUST_READ_LONG = new Set([
    '--list', '--evaluate', '--dry-run', '--summary', '--show', '--variables', '--dump', '--help', '--version',
    '--groups', '--changelog', '--completions', '--usage',
]);
const JUST_READ_SHORT = new Set(['l', 'n', 's', 'h', 'V']);
// Options that run something else, edit files or change the shell used for backticks.
const JUST_REFUSED_LONG = new Set(['--edit', '--init', '--command', '--choose', '--chooser', '--shell', '--shell-arg', '--shell-command']);
const JUST_REFUSED_SHORT = new Set(['e', 'c']);
// Options that pick which justfile is evaluated or what goes into the
// environment of its backticks and shell() calls. `--evaluate`/`--dry-run`
// still run every backtick and shell() in the chosen justfile, and
// `--dotenv-command CMD` runs CMD outright, so each one turns a read-only
// evaluation into running a program. `--justfile`/`-f` stays allowed for this
// checkout's own Justfile (JUST_OWN_JUSTFILE).
const JUST_SOURCE_LONG = new Set([
    '--justfile', '--justfile-name', '--global-justfile', '--working-directory',
    '--dotenv-command', '--dotenv-path', '--dotenv-filename',
]);
const JUST_SOURCE_SHORT = new Set(['f', 'g', 'd', 'E', 'F']);
const JUST_OWN_JUSTFILE = new Set(['Justfile', './Justfile']);
const JUST_VALUE_LONG = new Set([
    '--color', '--command-color', '--dump-format', '--list-heading', '--list-prefix', '--tempdir',
    '--timestamp-format', '--ceiling', '--alias-style', '--cygpath',
]);
// The same choices made through just's environment variables
// (JUST_JUSTFILE, JUST_DOTENV_COMMAND, ...); every JUST_* setting is refused.
const JUST_ENV = /^JUST_/;

function refuseJustSource(option) {
    return block(
        `Blocked: \`just ${option}\` picks another justfile or environment file, or runs a command to load one. ` +
            '`--evaluate` and `--dry-run` still run every backtick and shell() call in the justfile they load, and ' +
            '`--dotenv-command` runs its command outright, so only this checkout\'s own Justfile may be evaluated ' +
            '(`just --evaluate`, or `--justfile Justfile`).'
    );
}

function checkJust(args, env = {}) {
    const envKey = Object.keys(env).find((k) => JUST_ENV.test(k));
    if (envKey) return refuseJustSource(`with ${envKey}=`);
    let read = false;
    let fmt = false;
    let check = false;
    const recipes = [];
    const overrides = [];
    for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (a === '--') {
            for (const x of args.slice(i + 1)) (isAssignment(x) ? overrides : recipes).push(x);
            break;
        }
        if (a.startsWith('--')) {
            const name = a.split('=')[0];
            if (JUST_REFUSED_LONG.has(name)) {
                return block(`Blocked: \`just ${name}\` runs another command, edits files or changes the shell; only read-only evaluation is allowed.`);
            }
            if (JUST_SOURCE_LONG.has(name)) {
                const value = a.includes('=') ? a.slice(a.indexOf('=') + 1) : args[i + 1];
                if (name !== '--justfile' || !JUST_OWN_JUSTFILE.has(value)) return refuseJustSource(name);
                if (!a.includes('=')) i++;
                continue;
            }
            if (name === '--fmt') fmt = true;
            else if (name === '--check') check = true;
            else if (JUST_READ_LONG.has(name)) read = true;
            else if (name === '--set') {
                overrides.push(a);
                i += a.includes('=') ? 1 : 2;
            }
            else if (JUST_VALUE_LONG.has(name) && !a.includes('=')) i++;
            continue;
        }
        if (/^-[a-zA-Z]/.test(a)) {
            for (let k = 1; k < a.length; k++) {
                const ch = a[k];
                if (JUST_REFUSED_SHORT.has(ch)) {
                    return block(`Blocked: \`just -${ch}\` edits the Justfile or runs another command; only read-only evaluation is allowed.`);
                }
                if (JUST_READ_SHORT.has(ch)) read = true;
                if (JUST_SOURCE_SHORT.has(ch)) {
                    // A value may be attached (`-fPATH`, `-f=PATH`) or be the next word.
                    const attached = a.slice(k + 1).replace(/^=/, '');
                    const value = k === a.length - 1 ? args[i + 1] : attached;
                    if (ch !== 'f' || !JUST_OWN_JUSTFILE.has(value)) return refuseJustSource(`-${ch}`);
                    if (k === a.length - 1) i++;
                    break;
                }
            }
            continue;
        }
        (isAssignment(a) ? overrides : recipes).push(a);
    }
    // `just DIR/recipe` (any argument with a slash) searches DIR for a justfile
    // and evaluates that one instead of this checkout's.
    const searched = recipes.find((r) => r.includes('/'));
    if (searched) return refuseJustSource(searched);
    if (fmt && !check && !read) {
        return block('Blocked: `just --fmt` rewrites the Justfile; use `just --fmt --check` or `just --dump`.');
    }
    if (read || fmt || recipes.length === 0) {
        if (overrides.length === 0) return null; // bare `just` runs `just --list`
        return block(
            `Blocked: \`just\` variable override (${overrides[0]}) is refused. The Justfile builds shell() commands from its ` +
                'variables while evaluating, so an override can run any program even under --evaluate/--dry-run. ' +
                'Select an image with the AKMODS_KERNEL / AKMODS_VERSION / AKMODS_TARGET environment variables instead, ' +
                'e.g. `AKMODS_KERNEL=main just --evaluate version`.'
        );
    }
    const named = recipes.filter((r) => JUST_NAMED_RECIPES.includes(r));
    return block(
        `Blocked: \`just ${recipes.join(' ')}\` would run ${named.length ? `the host-heavy recipe(s) ${named.join(', ')}` : 'a recipe'} ` +
            'on this workstation (builds, kernel downloads, pushes, workflow regeneration). Read-only forms are fine: ' +
            '`just --list`, `just --evaluate [VAR]`, `just --dry-run <recipe>`, `just --show <recipe>`.'
    );
}

// ---------------------------------------------------------------------------
// Container engines, cosign, skopeo
// ---------------------------------------------------------------------------

const ENGINE_VALUE_FLAGS = [
    '--root', '--runroot', '--storage-driver', '--storage-opt', '--log-level', '--url', '--connection', '-c', '-H', '--host',
    '--config', '--context', '--cgroup-manager', '--events-backend', '--network-cmd-path', '--tmpdir', '--imagestore',
    '--hooks-dir', '--conmon', '--runtime', '--module', '--identity',
];
const ENGINE_READ_TOP = ['ps', 'images', 'inspect', 'version', 'info', 'search', 'logs', 'top', 'stats', 'port', 'diff', 'history', 'help'];
const ENGINE_READ_GROUPS = ['image', 'container', 'volume', 'network', 'pod', 'system', 'manifest', 'machine', 'secret'];
const ENGINE_READ_SUB = ['ls', 'list', 'ps', 'inspect', 'exists', 'df', 'info', 'version', 'history', 'diff', 'logs'];

/** podman/docker/nerdctl: read-only queries only; no local containers or builds on this workstation. */
function checkContainerEngine(cmd, args) {
    const { sub, rest } = firstWord(args, ENGINE_VALUE_FLAGS);
    if (sub === undefined) return null; // `podman --version`, `podman`
    if (ENGINE_READ_TOP.includes(sub)) return null;
    if (ENGINE_READ_GROUPS.includes(sub)) {
        const second = rest.find((a) => !a.startsWith('-'));
        if (second === undefined || ENGINE_READ_SUB.includes(second)) return null;
        return block(`Blocked: \`${cmd} ${sub} ${second}\` changes local container state; only ${ENGINE_READ_SUB.join('/')} are allowed under \`${sub}\`.`);
    }
    return block(
        `Blocked: \`${cmd} ${sub}\` would build, run, push, pull or log in with containers on this workstation ` +
            '(podman build|push|login|system prune and friends). Container verification runs in GitHub Actions on the pull request.'
    );
}

const COSIGN_READ = [
    'verify', 'verify-blob', 'verify-attestation', 'verify-blob-attestation', 'tree', 'triangulate', 'public-key',
    'version', 'download', 'help', 'completion',
];

/** cosign: verification only; signing and key generation are the release pipeline's job. */
function checkCosign(args) {
    const { sub } = firstWord(args, ['--output-file', '--timeout', '-d']);
    if (sub === undefined || COSIGN_READ.includes(sub)) return null;
    return block(`Blocked: \`cosign ${sub}\` signs, uploads or manages keys; only ${COSIGN_READ.join('/')} are allowed. Signing runs in CI with the repository secrets.`);
}

/** skopeo: inspect/list-tags only (copy, sync, delete and login write to registries). */
function checkSkopeo(args) {
    const { sub } = firstWord(args, ['--policy', '--registries.d', '--override-arch', '--override-os', '--override-variant', '--command-timeout', '--tmpdir']);
    if (sub === undefined || ['inspect', 'list-tags', 'help'].includes(sub)) return null;
    return block(`Blocked: \`skopeo ${sub}\` writes to or authenticates against a registry; only inspect and list-tags are allowed.`);
}

// ---------------------------------------------------------------------------
// Pre-approved linters and test runners (L1)
// ---------------------------------------------------------------------------
// settings.json allows `actionlint`, `yq` and `npx --yes bats@1.11.1 tests/unit`
// with any trailing arguments. Each has options that turn it into a launcher or
// a file writer: actionlint runs whatever -shellcheck/-pyflakes name (and pipes
// `run:` scripts to it), yq -i rewrites images.yaml, workflows or
// .claude/settings.json past their `ask` rules, and bats runs a formatter given
// by path.

/** Value of a Go-style flag (`-name v`, `-name=v`, `--name=v`) at args[i], or undefined if args[i] is not that flag. */
function goFlagValue(args, i, name) {
    const m = /^--?([^=]+)(?:=(.*))?$/s.exec(args[i]);
    if (!m || m[1] !== name) return undefined;
    return m[2] !== undefined ? m[2] : (args[i + 1] ?? '');
}

/** actionlint: -shellcheck/-pyflakes name the executable it runs. An empty value disables the integration. */
function checkActionlint(args) {
    for (let i = 0; i < args.length; i++) {
        for (const name of ['shellcheck', 'pyflakes']) {
            const value = goFlagValue(args, i, name);
            if (value === undefined || value === '') continue;
            return block(
                `Blocked: \`actionlint -${name} ${value}\` makes actionlint run "${value}" and feed it the workflows' ` +
                    '`run:` scripts. Run plain `actionlint` (it finds shellcheck on PATH), or pass ' +
                    `\`-${name}=\` to switch the integration off.`
            );
        }
    }
    return null;
}

// yq short options that take a value: the rest of a cluster (`-oyaml`) is that value.
const YQ_VALUE_SHORT = new Set(['p', 'o', 'I', 'f']);
const YQ_REFUSED_LONG = new Set(['--inplace', '--split-exp', '--split-exp-file', '--security-enable-system-operator']);

/** yq: reads only; in-place edits, split-file output and the system operator are refused. */
function checkYq(args) {
    const refuse = (what) =>
        block(
            `Blocked: \`yq ${what}\` writes files or runs commands. Pre-approved yq is for reading; make edits with ` +
                'the Edit tool so the ask rules for images.yaml, workflows and .claude/ still apply.'
        );
    for (const a of args) {
        if (a.startsWith('--')) {
            const name = a.split('=')[0];
            if (YQ_REFUSED_LONG.has(name)) return refuse(name);
            continue;
        }
        if (!/^-[a-zA-Z0-9]/.test(a)) continue;
        for (let k = 1; k < a.length; k++) {
            const ch = a[k];
            if (ch === 'i' || ch === 's') return refuse(`-${ch}`);
            if (YQ_VALUE_SHORT.has(ch)) break;
        }
    }
    return null;
}

const BATS_FORMATTERS = new Set(['pretty', 'tap', 'tap13', 'junit']);

// bats 1.11.1 options that take the next word as their value. bats parses no
// `--name=value` form, and a short value flag is only accepted last in a pack.
const BATS_VALUE_LONG = new Set([
    '--filter', '--formatter', '--report-formatter', '--output', '--jobs', '--parallel-binary-name', '--tempdir',
    '--gather-test-outputs-in', '--setup-suite-file', '--code-quote-style', '--filter-status', '--filter-tags',
    '--line-reference-format',
]);
const BATS_VALUE_SHORT = /^-[a-zA-Z]*[fFoj]$/;

/**
 * bats sources every file operand and the --setup-suite-file value as shell
 * code, so their top level runs: `bats fetch-kernel.sh` runs fetch-kernel.sh.
 * A word the shell could expand into a host script (`fetch-kerne?.sh`,
 * `build_files/{zfs,x}/*.sh`, `$F`) is refused too, since the expansion
 * happens after this check reads the word.
 */
function checkBatsSourced(word) {
    if (isHostScript(word)) return blockHostScript(`\`bats ${word}\` (bats runs the top level of every file it is given)`);
    if (/[*?[{}$`]/.test(word)) {
        return block(
            `Blocked: \`bats ${word}\`; bats runs the top level of every file it is given, and the shell expands ` +
                'this word before the guard can tell whether it names a host-modifying script. Name the test ' +
                'directory or the .bats files literally (`npx --yes bats@1.11.1 tests/unit`).'
        );
    }
    return null;
}

/** A formatter outside the built-in set is a path to a program bats runs. */
function checkBatsFormatter(value) {
    if (BATS_FORMATTERS.has(value)) return null;
    return block(
        `Blocked: \`bats\` formatter "${value}" is a program bats runs. Use a built-in formatter ` +
            `(${[...BATS_FORMATTERS].join(', ')}).`
    );
}

/** bats: a formatter given by path, a parallel binary, or a sourced host script is a program bats runs. */
function checkBats(args) {
    // Read the words in order, as bats does: a value option consumes the next
    // word whatever it looks like, so `-f --filter x` makes x an operand.
    for (let i = 0; i < args.length; i++) {
        const a = args[i];
        let r = null;
        if (BATS_VALUE_LONG.has(a) || BATS_VALUE_SHORT.test(a)) {
            const value = args[++i] ?? '';
            if (a === '--parallel-binary-name') r = block('Blocked: `bats --parallel-binary-name` names a program bats runs.');
            else if (a === '--setup-suite-file') r = checkBatsSourced(value);
            else if (a === '--formatter' || a === '--report-formatter' || a.endsWith('F')) r = checkBatsFormatter(value);
        } else if (!a.startsWith('-')) {
            r = checkBatsSourced(a);
        } else if (a.startsWith('--parallel-binary-name=')) {
            r = block('Blocked: `bats --parallel-binary-name` names a program bats runs.');
        } else {
            // Spellings bats itself rejects today, refused anyway in case a later release accepts them.
            const m = /^(?:--formatter=|--report-formatter=|-F)(.+)$/s.exec(a);
            if (m) r = checkBatsFormatter(m[1]);
        }
        if (r) return r;
    }
    return null;
}

// bats reads these from the environment as it reads -F/--formatter, --report-formatter and
// --parallel-binary-name: a formatter path is a program it runs, a report file is a file it writes.
// BATS_REPORT_OUTPUT_DIR is the folder -o/--output names: report files go there.
const BATS_ENV = /^BATS_(?:FORMATTER|REPORT_FORMATTER|REPORT_FILENAME|REPORT_OUTPUT_DIR|PARALLEL_BINARY_NAME)\+?$/;

/** bats: a variable that names a formatter or parallel program, or the file or folder the report goes to, is the option's own risk. */
function checkBatsEnv(env = {}) {
    for (const [key, value] of Object.entries(env)) {
        if (!BATS_ENV.test(key)) continue;
        const formatter = key === 'BATS_FORMATTER' || key === 'BATS_REPORT_FORMATTER';
        if (formatter && typeof value === 'string' && BATS_FORMATTERS.has(value)) continue;
        return block(
            `Blocked: \`${key}\` set for bats; bats runs the program a formatter variable names (a built-in formatter ` +
                `is fine: ${[...BATS_FORMATTERS].join(', ')}), runs the program BATS_PARALLEL_BINARY_NAME names and ` +
                'writes its report to the file BATS_REPORT_FILENAME names, which can replace this hook, in the ' +
                'folder BATS_REPORT_OUTPUT_DIR names, which can lie outside this checkout.'
        );
    }
    return null;
}

// bats options whose value is a file it sources (--setup-suite-file) or a
// folder it writes into (-o/--output for report files,
// --gather-test-outputs-in for each test's output).
const BATS_SOURCED_OPTION = '--setup-suite-file';
const BATS_OUTPUT_LONG = new Set(['--output', '--gather-test-outputs-in']);

/**
 * bats: the file operands and the --setup-suite-file value are files bats
 * sources, and the -o/--output and --gather-test-outputs-in values are
 * folders it writes into. Each must stay inside the checkout: an absolute
 * path elsewhere, a `..` that climbs out, `~` or a `$VAR` folder runs a file
 * from outside or writes files anywhere the user can. Read as checkBats()
 * reads the words; the `--name=value` spellings bats rejects today are
 * checked too, in case a later release accepts them. Relative words are read
 * from the checkout root: after a directory change C1 refuses bats anyway.
 */
function checkBatsOutside(args) {
    for (let i = 0; i < args.length; i++) {
        const a = args[i];
        let word;
        let writes = false;
        if (BATS_VALUE_LONG.has(a) || BATS_VALUE_SHORT.test(a)) {
            // No long value option ends in `o`, so this is -o or a pack that ends in it.
            writes = BATS_OUTPUT_LONG.has(a) || a.endsWith('o');
            if (writes || a === BATS_SOURCED_OPTION) word = args[i + 1];
            i++;
        } else if (!a.startsWith('-')) {
            word = a;
        } else {
            const m = /^(--setup-suite-file|--output|--gather-test-outputs-in)=(.*)$/s.exec(a);
            if (m) [, , word] = m;
            writes = m !== null && m[1] !== BATS_SOURCED_OPTION;
        }
        if (word === undefined || !mayReadOutside(word, false, false)) continue;
        return block(
            writes
                ? `Blocked: \`bats\` writing into \`${word}\`, a folder that may lie outside this checkout; bats is ` +
                      'pre-approved, so nothing would ask first. Give -o/--output and --gather-test-outputs-in a ' +
                      'folder inside the checkout (`-o tests/out`).'
                : `Blocked: \`bats ${word}\`, a file that may lie outside this checkout; bats runs the top level of ` +
                      'every file it is given and of --setup-suite-file, it is pre-approved, so nothing would ask first. ' +
                      'Name test files inside the checkout (`npx --yes bats@1.11.1 tests/unit`).'
        );
    }
    return null;
}

// npm reads any of its settings from a variable with this prefix, in either case.
const NPM_CONFIG_ENV = /^npm_config_/i;
// npm takes its global folder from PREFIX, or without it puts DESTDIR in front of the default one, and reads
// settings from etc/npmrc in it (`NAME+` is `NAME+=`).
const NPM_PREFIX_ENV = /^(?:PREFIX|DESTDIR)\+?$/;

/**
 * npx runs before bats does. It is a node program, so NODE_OPTIONS can load a
 * file into it, and an npm setting can pick the server bats is downloaded from
 * (registry, or userconfig, a file that sets it) or the program npx starts bats
 * through (script_shell). Every npm setting is refused: a list of the harmful
 * ones would have to follow npm's own. PREFIX and DESTDIR are refused because
 * each moves the global npmrc, which can set the same things.
 */
function checkNpxEnv(env) {
    const key = Object.keys(env).find(
        (k) => NPM_CONFIG_ENV.test(k) || NPM_PREFIX_ENV.test(k) || (/^NODE_/.test(k) && !SAFE_ENV.has(k))
    );
    if (key === undefined) return null;
    return block(
        `Blocked: \`${key}\` set for npx; NODE_* variables can load code into npx, and npm_config_* variables and ` +
            'PREFIX or DESTDIR (which pick the npmrc npm reads) can change where it downloads bats from or which program it ' +
            'starts bats with. The npx bats run is pre-approved, so nothing would ask first. Run it without that variable.'
    );
}

/** npx: check the bats command line when npx runs bats (and C1 when the directory may have changed). */
function checkNpx(args, moved = false, stdinFrom = undefined, env = {}, outs = []) {
    const at = args.findIndex((a) => /^bats(@[^/\s]*)?$/.test(a));
    if (at === -1) return null;
    return (
        checkNpxEnv(env) ??
        checkBatsEnv(env) ??
        checkBats(args.slice(at + 1)) ??
        checkSecretRead('bats', args.slice(at + 1), stdinFrom) ??
        checkBatsOutside(args.slice(at + 1)) ??
        checkApprovedFileWrite(`npx ${args[at]}`, outs) ??
        (moved ? refuseMovedCwd(`npx ${args[at]}`) : null)
    );
}

// ---------------------------------------------------------------------------
// Writes of signing material
// ---------------------------------------------------------------------------

/**
 * certs/ holds the repository's signing keys (committed empty or as public
 * `.test` keys; the real ones are repository secrets written by CI). Writing
 * anything under certs/ (any depth) but a `.test` file, or any private-key-looking file anywhere,
 * would put real signing material on disk, or recreate the 1-byte-key failure
 * documented in FORK-PATCHES.md.
 */
function checkWriteTarget(path, cwdInCerts = false, cwdMoved = false) {
    let p = String(path);
    // /dev/null, /dev/stdout: but `/dev/fd/../../self/cwd/x` climbs out through the /dev/fd link.
    if (p === '' || (p.startsWith('/dev/') && !p.split('/').includes('..'))) {
        return null;
    }
    const guarded = guardedFileWrite(p, cwdMoved);
    if (guarded) return guarded;
    // `cd certs/production && cp /tmp/x KSIGN.der` writes under certs/ too.
    if (cwdInCerts && !p.startsWith('/') && !p.startsWith('~')) p = `certs/${p}`;
    const name = basename(p);
    const inCerts = /(^|\/)certs(\/.*)?$/.test(p) && !name.endsWith('.test');
    const keyLike = /\.(priv|key|pem|p12|pfx)$/i.test(name);
    if (!inCerts && !keyLike) return null;
    return block(
        `Blocked: writing "${p}" would put real signing material on this machine (certs/ files other than *.test, or any ` +
            '.priv/.key/.pem file). Signing keys come from repository secrets in CI; an empty or partial key written to ' +
            'certs/private_key.priv defeats the build\'s test-key fallback.'
    );
}

// The checkout's own root, with and without links resolved (`/home` may be a
// link to `/var/home`). The hook file lies inside it, so it exists; should
// resolving it throw anyway, main() refuses (fail closed).
function checkoutRoots() {
    return [resolve(ROOT), realpathSync(ROOT)];
}

/** Whether absolute `path`, read without following links, is the checkout or inside it. */
function absoluteInCheckout(path) {
    const p = normalize(path);
    return checkoutRoots().some((root) => p === root || p.startsWith(`${root}/`));
}

/**
 * Whether `path` is an absolute path that surely names a file outside the
 * checkout. Reading it without following links is not enough: /proc/self/cwd
 * and /dev/fd are links back into the checkout, and `..` after a link climbs
 * from the link's target. So a `..` segment, /proc and /dev/fd are never
 * plainly outside, and the folder holding the file is resolved when it exists.
 */
function plainlyOutsideCheckout(path) {
    if (!path.startsWith('/')) return false;
    if (path.split('/').includes('..') || /^\/(?:proc|dev)(?:\/|$)/.test(normalize(path))) return false;
    if (absoluteInCheckout(path)) return false;
    try {
        return !absoluteInCheckout(`${realpathSync(dirname(path))}/${basename(path)}`);
    } catch {
        return true; // the folder does not exist, so no link in it leads anywhere
    }
}

// The file .claude/settings.json and its local twin hold the permission rules
// and register this hook; ~/.claude/settings.json does the same for every
// project on the machine.
const AGENT_SETTINGS = ['settings.json', 'settings.local.json'];

/** Whether one path segment is, or as a wildcard may match, `name`. Bash matches a leading dot only when it is written. */
function segmentMayBe(segment, name) {
    if (segment === name) return true;
    if (!/[*?[]/.test(segment)) return false;
    return (!name.startsWith('.') || segment.startsWith('.')) && globMatches(segment, name);
}

/**
 * K1: the checkout's cosign.pub is the public key users verify signed images
 * against, and the agent settings file holds the permission rules and
 * registers this hook. A redirection (`git diff HEAD >cosign.pub`,
 * `git log -1 >>.claude/settings.json`) or any other write replaces them with
 * no prompt under a pre-approved read command. A cosign.pub that is plainly
 * outside the checkout (`cp cosign.pub /tmp/cosign.pub`) is a copy and may be
 * written; a settings file is refused wherever it is, since the one in the
 * home folder holds rules too.
 */
function guardedFileWrite(path, cwdMoved = false) {
    // cwdMoved is false, true (the line changed directory) or 'hooks' (it changed into a
    // folder that may be .git/hooks).
    const segs = normalize(path).split('/');
    const name = segs[segs.length - 1];
    const folder = segs[segs.length - 2];
    // Once the line has changed directory (`cd .claude && ... >settings.json`), a relative
    // path may name the file inside .claude whatever folder it spells.
    const relativeMoved = cwdMoved && !path.startsWith('/') && !path.startsWith('~');
    const inClaude = folder !== undefined && segmentMayBe(folder, '.claude');
    if ((inClaude || relativeMoved) && AGENT_SETTINGS.some((n) => segmentMayBe(name, n))) {
        return block(
            `Blocked: writing "${path}" would replace the agent settings that hold the permission rules and register this ` +
                'hook, so later commands would meet other rules or no hook. Change .claude/settings.json in a pull ' +
                'request a human reviews.'
        );
    }
    if (segmentMayBe(name, 'cosign.pub') && !plainlyOutsideCheckout(path)) {
        return block(
            `Blocked: writing "${path}" would replace cosign.pub, the public key users verify signed images against. ` +
                'Print the output to stdout instead, and change cosign.pub in a pull request a human reviews.'
        );
    }
    if (writesGitConfig(segs, relativeMoved, relativeMoved && cwdMoved === 'hooks')) {
        return block(
            `Blocked: writing "${path}" would change git's configuration or hooks (.git/config, .git/hooks/, ` +
                '~/.gitconfig, ~/.config/git/config). A pre-approved git command can print any text, so the write ' +
                'could add a core.fsmonitor, pager or diff program that the next git status or git diff runs. ' +
                'Leave git\'s configuration alone; ask the owner if it needs a change.'
        );
    }
    return null;
}

// Files git reads its configuration from, or runs as hooks: the repository's
// .git/config (and config.worktree), anything under .git/hooks/, ~/.gitconfig
// and the XDG ~/.config/git/config. `git log --format=...` prints any text, so
// `git log -1 >>.git/config` adds a core.fsmonitor or diff driver that the next
// pre-approved git status or git diff runs.
const GIT_CONFIG_NAMES = ['config', 'config.worktree'];

/** K1: whether the path segments `segs` may name a git configuration file or hook. */
function writesGitConfig(segs, relativeMoved, inHooks = false) {
    const name = segs[segs.length - 1];
    const folder = segs[segs.length - 2];
    const configName = GIT_CONFIG_NAMES.some((n) => segmentMayBe(name, n));
    if (segmentMayBe(name, '.gitconfig')) return true;
    if (configName && folder !== undefined && (segmentMayBe(folder, '.git') || segmentMayBe(folder, 'git'))) return true;
    // `.git/hooks/pre-commit`, at any depth below the hooks folder.
    for (let j = 1; j < segs.length - 1; j++) {
        if (segmentMayBe(segs[j - 1], '.git') && segmentMayBe(segs[j], 'hooks')) return true;
    }
    // Once the line has changed directory (`cd .git && ... >>config`), a relative
    // `config` may be the repository's own, and a `hooks` folder may be .git/hooks.
    if (relativeMoved && configName) return true;
    // `cd .git/hooks && cp /tmp/x post-checkout`: after a cd into a folder that may be
    // .git/hooks, any relative file is a hook.
    if (inHooks && !/^(\d+|-)$/.test(name)) return true;
    return relativeMoved && segs.slice(0, -1).some((s) => segmentMayBe(s, 'hooks'));
}

/**
 * S1: whether `word`, read as a file shellcheck or `bash -n` opens, may lie
 * outside the checkout. Both print lines of the file they read, and no list
 * of secret names covers every file in a home folder (`~/.pypirc`), so a
 * file there is refused by where it is. A word starting with `~`, or holding
 * `$` or a backtick, can expand to any folder; an absolute path must lie
 * inside the checkout; a relative one may not climb out with `..` (or a
 * wildcard that matches `..`), and once the session has left the checkout,
 * or the line has moved it, no relative path is known to stay inside.
 */
function mayReadOutside(word, moved, left) {
    const forms = braceForms(word);
    // More brace forms than the reader expands: not known to stay inside.
    return forms === null || forms.some((form) => {
        if (form.startsWith('~') || /[$`]/.test(form)) return true;
        const segs = form.split('/');
        if (segs.some((s) => s !== '..' && segmentMayBe(s, '..'))) return true;
        if (form.startsWith('/')) return !absoluteInCheckout(form);
        if (left) return true;
        if (!segs.includes('..')) return false;
        if (moved) return true;
        const p = normalize(form);
        return p === '..' || p.startsWith('../');
    });
}

/** S1: refuse a shellcheck or `bash -n` operand, `--option=VALUE` value or stdin file that may lie outside the checkout. */
function checkOutsideRead(what, args, stdinFrom, moved, left) {
    const words = [];
    // shellcheck reads the value of -P / --source-path as a list of paths split at ':'.
    const pathList = (value, isList) => (isList ? value.split(':') : [value]);
    let sourcePathValue = false;
    for (const a of args) {
        if (a.startsWith('-')) {
            if (a.startsWith('--') && a.includes('=')) words.push(...pathList(a.slice(a.indexOf('=') + 1), a.startsWith('--source-path=')));
            // shellcheck -P/tmp, or -xaP/tmp in a bundle: the source path attached to the flag.
            else if (/^-[a-zA-Z]*P./.test(a) && !a.startsWith('--')) words.push(...pathList(/^-[a-zA-Z]*?P(.+)$/.exec(a)[1], true));
        } else words.push(...pathList(a, sourcePathValue));
        sourcePathValue = a === '--source-path' || (!a.startsWith('--') && /^-[a-zA-Z]*P$/.test(a));
    }
    if (stdinFrom !== undefined) words.push(stdinFrom);
    for (const word of words) {
        spend();
        if (mayReadOutside(word, moved, left)) {
            return block(
                `Blocked: \`${what}\` reading \`${word}\`, a file that may lie outside this checkout; ${what} prints ` +
                    'lines of the files it reads, it is pre-approved, so nothing would ask first, and files in the home ' +
                    'folder can hold tokens no list of secret names covers (~/.pypirc). Name files inside the checkout.'
            );
        }
    }
    return null;
}

/** The operands of `args` that are not options or the values of `valueFlags`. */
function operands(args, valueFlags) {
    const out = [];
    for (let i = 0; i < args.length; i++) {
        if (valueFlags.includes(args[i])) i++;
        else if (!args[i].startsWith('-')) out.push(args[i]);
    }
    return out;
}

/**
 * The values given to any of `flags`: `-o VALUE` and `-o=VALUE`; with `short`,
 * a one-letter flag also inside a bundle (`-sSLo VALUE`) or with its value
 * attached (`-oVALUE`), as curl, wget and tar read them.
 */
function optionValues(args, flags, short = false) {
    const out = [];
    args.forEach((a, n) => {
        for (const f of flags) {
            if (a === f) out.push(args[n + 1] ?? '');
            else if (a.startsWith(`${f}=`)) out.push(a.slice(f.length + 1));
            else if (short && f.length === 2) {
                const m = new RegExp(`^-[a-zA-Z#]*${f[1]}(.*)$`).exec(a);
                if (m) out.push(m[1] === '' ? (args[n + 1] ?? '') : m[1]);
            }
        }
    });
    return out;
}

/**
 * Commands whose operands are write destinations (tee, cp, mv, install, ln,
 * truncate, rsync, dd of=, openssl -out, sed -i, curl -o, wget -O, tar -x -C,
 * unzip -d). curl -O, wget, tar -x and unzip with no destination write into
 * the current directory, so `.` is their target.
 */
function checkWriteCommand(cmd, args, cwdInCerts = false, cwdMoved = false) {
    const plain = args.filter((a) => !a.startsWith('-'));
    let targets = [];
    if (cmd === 'tee' || cmd === 'truncate') targets = plain;
    else if (cmd === 'rsync') targets = plain.slice(-1);
    else if (cmd === 'sed') {
        // -i edits each file operand in place; without -e/-f the first operand is the script.
        if (args.some((a) => /^-[a-zA-Z]*i/.test(a) || a === '--in-place' || a.startsWith('--in-place='))) {
            const files = operands(args, ['-e', '-f', '-l', '--expression', '--file', '--line-length']);
            const scripted = args.some((a) => /^-[a-zA-Z]*[ef]/.test(a) || /^--(expression|file)(=|$)/.test(a));
            targets = scripted ? files : files.slice(1);
        }
    } else if (cmd === 'curl') {
        targets = optionValues(args, ['-o', '--output', '--output-dir'], true);
        // -O names the file after the URL and saves it in the current directory, unless --output-dir moves it.
        const remoteName = args.some((a) => /^-[a-zA-Z#]*O/.test(a) || /^--remote-name(-all)?$/.test(a));
        if (remoteName && optionValues(args, ['--output-dir']).length === 0) targets.push('.');
        // `-o -` prints to stdout and writes no file.
        targets = targets.filter((t) => t !== '-');
    } else if (cmd === 'wget') {
        targets = optionValues(args, ['-O', '--output-document', '-P', '--directory-prefix'], true);
        // With no -O or -P, wget saves into the current directory.
        if (targets.length === 0 && !args.includes('--spider')) targets.push('.');
        // `-O-` prints to stdout and writes no file.
        targets = targets.filter((t) => t !== '-');
    } else if (cmd === 'tar') {
        const extract =
            /^[a-zA-Z]*x/.test(args[0] ?? '') || args.some((a) => /^-[a-zA-Z]*x/.test(a) || a === '--extract' || a === '--get');
        if (extract) {
            targets = optionValues(args, ['-C', '--directory'], true);
            // With no -C, tar extracts into the current directory.
            if (targets.length === 0) targets.push('.');
        }
    } else if (cmd === 'unzip') {
        // -l, -t, -p, -v, -z and -Z only list, test or print; otherwise unzip extracts into -d or the current directory.
        // The class stops at `d`, whose value may follow in the same word (`-dDIR`).
        if (!args.some((a) => /^-[a-ce-zA-Z]*[ltpvzZ]/.test(a))) {
            targets = optionValues(args, ['-d'], true);
            if (targets.length === 0) targets.push('.');
        }
    } else if (['cp', 'mv', 'install', 'ln'].includes(cmd)) {
        targets = plain.slice(-1);
        let sources = plain.slice(0, -1);
        args.forEach((a, n) => {
            if (a === '-t' || a === '--target-directory') targets.push(args[n + 1] ?? '');
            else if (a.startsWith('--target-directory=')) targets.push(a.slice(19));
        });
        // With -t every operand is a source (and the value after -t is read as one here).
        if (targets.length > 1) sources = plain;
        // A directory target receives each source under its own name: `cp /tmp/x settings.json .claude/`.
        for (const t of targets) {
            for (const src of sources) {
                const r = src === t || src === '' ? null : guardedFileWrite(`${t.replace(/\/+$/, '')}/${basename(src)}`, cwdMoved);
                if (r) return r;
            }
        }
    } else if (cmd === 'dd') targets = args.filter((a) => a.startsWith('of=')).map((a) => a.slice(3));
    else if (cmd === 'openssl') targets = optionValues(args, ['-out', '-keyout']);
    for (const t of targets) {
        const r = checkWriteTarget(t, cwdInCerts, cwdMoved);
        if (r) return r;
    }
    return null;
}

// Programs that only read the files they name (or only print or test their
// words), so they may name certs/; see checkCertsOperands().
const CERTS_READERS = new Set([
    'cat', 'head', 'tail', 'ls', 'stat', 'file', 'wc', 'grep', 'egrep', 'fgrep', 'rg',
    'diff', 'cmp', 'md5sum', 'echo', 'printf', 'test', '[', '[[',
]);
// find actions that delete, write a file or run a program.
const FIND_WRITES = new Set(['-delete', '-exec', '-execdir', '-ok', '-okdir', '-fprint', '-fprint0', '-fprintf', '-fls']);
// git subcommands that only read.
const GIT_READS = new Set(['log', 'show', 'diff', 'status', 'blame', 'ls-files']);

/** Whether `word` is a path under certs/ (any depth) other than a `.test` file. URLs are not paths. */
function namesCerts(word, cwdInCerts) {
    let p = String(word);
    if (p === '' || p.startsWith('/dev/') || /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(p)) return false;
    if (cwdInCerts && !p.startsWith('/') && !p.startsWith('~')) p = `certs/${p}`;
    return /(^|\/)certs(\/.*)?$/.test(p) && !basename(p).endsWith('.test');
}

/**
 * The indexes of the words in `args` that name a path under certs/: each word
 * that is not an option, the value of each `--opt=value` (and `-opt=value`),
 * and a value attached to a short option (`-Ccerts/production`). A relative
 * word or `=` value counts as under certs/ when the cwd is; an attached short
 * value only when it spells certs/ out, since `-ql` is not a file.
 */
function certsOperands(args, cwdInCerts) {
    const hits = [];
    args.forEach((a, n) => {
        let hit;
        if (!a.startsWith('-')) hit = namesCerts(a, cwdInCerts);
        else {
            const eq = a.indexOf('=');
            hit = eq !== -1 && namesCerts(a.slice(eq + 1), cwdInCerts);
            for (let k = 2; !hit && !a.startsWith('--') && k < a.length; k++) hit = namesCerts(a.slice(k), false);
        }
        if (hit) hits.push(n);
    });
    return hits;
}

/** The git subcommand in `args`, past git's global options. */
function gitSubcommand(args) {
    for (let i = 0; i < args.length; i++) {
        if (GIT_GLOBAL_OPTIONS_WITH_VALUE.includes(args[i])) i++;
        else if (!args[i].startsWith('-')) return args[i];
    }
    return undefined;
}

/** Whether `cmd` only reads the certs/ paths at `hits` in `args`. */
function readsCertsOnly(cmd, args, hits) {
    if (CERTS_READERS.has(cmd) || /^sha\d*sum$/.test(cmd)) return true;
    // less -o/-O/--log-file/--LOG-FILE copies what it shows into a file.
    if (cmd === 'less') return !args.some((a) => /^-[a-zA-Z]*[oO]/.test(a) || /^--(log-file|LOG-FILE)(=|$)/.test(a));
    if (cmd === 'find') return !args.some((a) => FIND_WRITES.has(a));
    // openssl SUBCOMMAND -in FILE, with no -out or -keyout anywhere.
    if (cmd === 'openssl') {
        return (
            !args.some((a) => /^-(out|keyout)(=|$)/.test(a)) &&
            hits.every((n) => n === 0 || args[n - 1] === '-in' || args[n].startsWith('-in='))
        );
    }
    if (cmd === 'git') return GIT_READS.has(gitSubcommand(args));
    return false;
}

/**
 * K1 by default: a command that names a path under certs/ is refused unless it
 * is one of the few that only read it. Listing every program that writes
 * (git checkout/restore, patch, bsdtar, cpio, ...) can never be complete;
 * checkWriteCommand() still covers writers that name no certs/ path (curl -O,
 * wget, tar -x into the current directory, redirects).
 */
function checkCertsOperands(cmd, args, cwdInCerts = false) {
    const hits = certsOperands(args, cwdInCerts);
    if (hits.length === 0 || readsCertsOnly(cmd, args, hits)) return null;
    const p = args[hits[0]];
    return block(
        `Blocked: \`${cmd}\` names "${p}" under certs/, which holds the signing material. Only read-only commands may ` +
            'name it (cat, less, head, tail, ls, stat, file, wc, grep, rg, find without -delete/-exec, sha*sum, md5sum, ' +
            'diff, cmp, openssl with -in and no -out/-keyout, git log/show/diff/status/blame/ls-files). Signing keys ' +
            'come from repository secrets in CI; change certs/ in a pull request a human reviews.'
    );
}

/**
 * K1 behind xargs: `find certs | xargs rm` hands the writer its certs/ paths
 * on stdin at run time, so checkCertsOperands() never sees them. Refuse a
 * command that is not read-only when its input can name certs/: the session is
 * already under certs/, a segment piped into it names certs/, or a here-string
 * or heredoc fed to it does.
 */
function checkXargsCerts(cmd, args, words, cwdInCerts = false) {
    if (readsCertsOnly(cmd, args, [])) return null;
    const fedText = [words.hereString, words.heredocBody].filter((t) => typeof t === 'string');
    let feeds = cwdInCerts || fedText.some((t) => t.split(/\s+/).some((x) => namesCerts(x, false)));
    for (let p = words.pipedFrom; !feeds && p; p = p.pipedFrom) feeds = certsOperands(p, false).length > 0;
    if (!feeds) return null;
    return block(
        `Blocked: \`xargs ${cmd}\` gets file names under certs/, which holds the signing material, at run time. ` +
            'Only read-only commands may take them (cat, grep, sha*sum, ...). Signing keys come from repository ' +
            'secrets in CI; change certs/ in a pull request a human reviews.'
    );
}

// ---------------------------------------------------------------------------
// Segment / command analysis
// ---------------------------------------------------------------------------

/**
 * `find ... -exec|-execdir|-ok|-okdir CMD ARGS ;` (or `{} +`) runs CMD for each
 * file: analyse each such command like a segment of its own. -execdir and
 * -okdir run it from the directory of each file (C1). `{}` is replaced by
 * each file found, which may be fetch-kernel.sh or a build_files/ script, so
 * the command is checked a second time as if {} named one (H2).
 */
function checkFindExec(args, state, moved, left) {
    for (let i = 0; i < args.length; i++) {
        if (!FIND_EXEC.includes(args[i])) continue;
        let end = i + 1;
        while (end < args.length && args[end] !== ';' && !(args[end] === '+' && args[end - 1] === '{}')) end++;
        const inner = args.slice(i + 1, end);
        // -execdir and -okdir run it in the folder of each file found (C1, C2).
        const dir = args[i].endsWith('dir');
        const st = () => Object.assign(Object.create(state), moved || dir ? { cwdMoved: true, cwdLeft: left || dir } : {});
        const r = checkSegment(inner, st());
        if (r) return r;
        if (inner.some((x) => x.includes('{}')) && checkSegment(inner.map((x) => x.replaceAll('{}', 'fetch-kernel.sh')), st())) {
            return blockHostScript(`\`find ${args[i]} ${inner.join(' ')}\` (run on each file find reaches)`);
        }
        i = end;
    }
    return null;
}

// ---------------------------------------------------------------------------
// Secret files printed by a pre-approved program (S1)
// ---------------------------------------------------------------------------

// File names that hold secrets: .env and .env.* (not .envrc), netrc files,
// private keys by extension, and SSH private keys. A name ending `.pub` is public.
const SECRET_NAME = /^(?:\.env(?:\..*)?|\.netrc|_netrc|\.npmrc|\.git-credentials|id_(?:rsa|dsa|ecdsa|ed25519)(?:[-_.].*)?|.+\.(?:key|pem|priv|p12|pfx|jks))$/i;
// Dotfiles that are secrets under any reading. Where a program takes a filter
// (jq, yq), any other bare dot word, such as `.data.key`, is a path into the
// document and not a file name.
const SECRET_DOTFILE = /^\.(?:env(?:\..*)?|netrc|npmrc)$/i;
// Credential files known by their folder: the GitHub CLI login, the container
// registry logins, git's credential store in its XDG place (~/.config/git/credentials),
// the AWS access keys (~/.aws/credentials), kubectl's config (~/.kube/config), Google Cloud's
// application default credentials, and anything under ~/.ssh, at any depth (`~/.ssh/keys/deploy`),
// other than a public key.
const SECRET_PATH = /(?:^|\/)(?:gh\/hosts\.yml|\.docker\/config\.json|containers\/auth\.json|git\/credentials|\.aws\/credentials|\.kube\/config|gcloud\/application_default_credentials\.json)$/;
const SSH_PATH = /(?:^|\/)\.ssh\/(?:[^/]+\/)*[^/]+$/;
// File names a wildcard is matched against (`jq . *.key`, `shellcheck .e*`).
// Folder-and-file samples a wildcard anywhere in the last segments is matched against, segment by segment.
const SECRET_PATH_SAMPLES = ['gh/hosts.yml', '.docker/config.json', 'containers/auth.json', 'git/credentials', '.aws/credentials', '.kube/config', 'gcloud/application_default_credentials.json', '.ssh/id_rsa', '.ssh/config', '.ssh/known_hosts', '.ssh/authorized_keys'];
const SECRET_SAMPLES = ['.env', '.env.local', '.netrc', '.npmrc', '.git-credentials', 'id_rsa', 'id_ed25519', 'server.pem', 'cosign.key', 'x.priv', 'x.p12'];

/** Whether `word`, one brace form of an argument, names (or as a wildcard may name) a file that holds secrets. */
function namesSecretFile(word, filter = false) {
    // Collapse `//` and drop `/./` so `gh//hosts.yml` and `gh/./hosts.yml` read as `gh/hosts.yml`.
    let path = word.replace(/\/{2,}/g, '/');
    while (/\/\.\//.test(path)) path = path.replace(/\/\.\//g, '/');
    path = path.replace(/\/\.$/, '').replace(/\/+$/, '');
    const name = basename(path);
    if (SECRET_PATH.test(path)) return true;
    if (SSH_PATH.test(path) && !name.endsWith('.pub')) return true;
    const filterWord = filter && name.startsWith('.') && !path.includes('/') && !SECRET_DOTFILE.test(name);
    if (!filterWord && SECRET_NAME.test(name) && !name.toLowerCase().endsWith('.pub')) return true;
    if (/[*?[]/.test(path)) {
        const segs = path.split('/');
        const pathHit = SECRET_PATH_SAMPLES.some((sample) => {
            const parts = sample.split('/');
            if (segs.length < parts.length) return false;
            const tail = segs.slice(segs.length - parts.length);
            if (parts[0] === '.ssh' && tail[1].toLowerCase().endsWith('.pub')) return false;
            return parts.every((part, i) => (!part.startsWith('.') || tail[i].startsWith('.')) && globMatches(tail[i], part));
        });
        if (pathHit) return true;
        // A wildcard that can match the `.ssh` folder, with the file at any depth below it (`~/.s*/keys/deploy`).
        const sshHit = segs.slice(0, -1).some((seg) => seg.startsWith('.') && globMatches(seg, '.ssh'));
        if (sshHit && !name.toLowerCase().endsWith('.pub')) return true;
    }
    if (/[*?[]/.test(name)) {
        // Bash does not let a leading wildcard match a leading dot.
        return SECRET_SAMPLES.some((s) => (!s.startsWith('.') || name.startsWith('.')) && globMatches(name, s));
    }
    return false;
}

/**
 * A program that prints lines of the files it reads: jq and yq print their
 * input (`jq -R . .env`), shellcheck and actionlint quote each line they flag,
 * and bats prints the line it fails to run. Each is pre-approved in
 * .claude/settings.json with any arguments, so pointed at a file that holds a
 * secret it would print it with no prompt. No word may name one, as an
 * operand, as an option's `=VALUE`, or as the file on stdin (`< .env`).
 * jq and yq also take a filter, so `.data.key` there is not a file name.
 */
function checkSecretRead(what, args, stdinFrom, filter = false) {
    const words = args.map((a) => (a.startsWith('-') && a.includes('=') ? a.slice(a.indexOf('=') + 1) : a));
    if (stdinFrom !== undefined) words.push(stdinFrom);
    for (const word of words) {
        spend();
        const forms = braceForms(word);
        if (forms === null) return block(`Blocked: \`${what} ${word}\` has more brace forms than this hook reads.`);
        if (forms.some((f) => namesSecretFile(f, filter))) {
            return block(
                `Blocked: \`${what}\` reading \`${word}\`, a file that can hold secrets (.env, .env.*, .netrc, private keys, ` +
                    `~/.ssh, the GitHub CLI or registry logins); ${what} prints lines of the files it reads, and it is ` +
                    'pre-approved, so nothing would ask first. Leave that file out.'
            );
        }
    }
    return null;
}

/** `git diff` prints any file it is given as a plain file when one operand is outside the tree, and `git log --stdin` reads a list from stdin. */
function checkGitSecretRead(args, stdinFrom, outs = []) {
    const sub = gitSubcommand(args);
    const what = `git ${sub ?? ''}`.trim();
    const read = checkSecretRead(what, sub === 'diff' ? args : [], stdinFrom);
    if (read) return read;
    // `git diff HEAD >.env` overwrites the file with what git prints.
    for (const out of outs) {
        spend();
        const forms = braceForms(out);
        if (forms === null) return block(`Blocked: \`${what} >${out}\` has more brace forms than this hook reads.`);
        if (forms.some((f) => namesSecretFile(f))) {
            return block(
                `Blocked: \`${what}\` writing into \`${out}\`, a file that can hold secrets (.env, .env.*, .netrc, private keys, ` +
                    '~/.ssh, git credentials, the GitHub CLI or registry logins); the redirection would overwrite it. ' +
                    'Write to another file.'
            );
        }
    }
    return null;
}

// The git subcommands .claude/settings.json pre-approves (`Bash(git log:*)` and the like).
const PREAPPROVED_GIT = new Set(['status', 'diff', 'log', 'show', 'branch', 'fetch']);
// Redirection targets that name no file: a descriptor copy or close (`2>&1`, `>&-`),
// and the devices that only pass output on.
const NO_FILE_TARGET = /^(?:\d+|-|\/dev\/(?:null|stdout|stderr|tty|fd\/(?:\d+|N)))$/;

/**
 * K1: a pre-approved git command writes no file at all (#443). `git log --format=`
 * and `git show REV:PATH` print any text, so a redirection onto any path would
 * write chosen bytes with no prompt: `git log -1 >.claude/hooks/guard-bash.mjs`
 * replaces this hook, which runs before every later Bash call, and refusing only
 * named files leaves every other file (the Edit/Write paths marked ask included)
 * writable. The reader files `2>&1` and `>1` alike, so a target made only of
 * digits is read as a descriptor.
 */
function checkGitFileWrite(args, outs = []) {
    const sub = gitSubcommand(args);
    if (!PREAPPROVED_GIT.has(sub)) return null;
    const out = outs.find((o) => o !== '' && !NO_FILE_TARGET.test(o));
    if (out === undefined) return null;
    return block(
        `Blocked: \`git ${sub}\` writing into \`${out}\`. git ${sub} is pre-approved as a read-only command, and ` +
            `a redirection would let it write chosen text into any file (this hook included) with no prompt. ` +
            'Read the output directly, or write the file with the Edit or Write tool.'
    );
}

/**
 * K1: the other pre-approved commands write no file either (#449). `jq -n '"x"'`
 * and `yq -n '"x"'` print any text, and the shell truncates a redirection target
 * before the command starts, so `shellcheck --version >.claude/hooks/guard-bash.mjs`
 * empties this hook with no prompt. Same descriptor and device exemptions as git.
 */
function checkApprovedFileWrite(what, outs = []) {
    const out = outs.find((o) => o !== '' && !NO_FILE_TARGET.test(o));
    if (out === undefined) return null;
    return block(
        `Blocked: \`${what}\` writing into \`${out}\`. ${what} is pre-approved as a read-only command, and ` +
            'a redirection would let it write into any file (this hook included) with no prompt. ' +
            'Read the output directly, or write the file with the Edit or Write tool.'
    );
}

// Pre-approved `just` forms (`Bash(just --list:*)` and the like) start with one of these.
const APPROVED_JUST = new Set(['--list', '--evaluate', '--dry-run', '--show', '--summary']);

/** Index of the shell's leading `-c` option, or -1: a shell stops reading options at its first operand or `--`. */
function leadingCIndex(args) {
    for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (a === '--' || !/^[-+]/.test(a) || a.length === 1) return -1;
        if (/^-[a-zA-Z]*c[a-zA-Z]*$/.test(a)) return i;
        if (a === '--rcfile' || a === '--init-file' || (/[oO]$/.test(a) && !a.startsWith('--'))) i++;
    }
    return -1;
}

// Programs checkSegment() reads for a secret file (S1).
const SECRET_PRINTERS = new Set(['jq', 'yq', 'shellcheck', 'actionlint', 'bats', 'checkbashisms', 'shfmt']);

// Every name checkSegment() checks or looks through.
const CHECKED_NAMES = new Set([...LOOKTHROUGH, 'systemd-run']);
// How the shell may build one of those names out of a word (brace groups,
// wildcards); see commandNameReader() in shell-reader.mjs.
const { builtCommandName, namesCheckedCommand } = commandNameReader(CHECKED_NAMES);

/**
 * For a segment whose command is a program this hook neither checks nor steps
 * over (`setarch x86_64 sudo dnf ...`, `prlimit ...`, `script -qc '...'`), the
 * refusal for the checked command it would run, or null. Each later word that
 * names a checked command is checked from there to the end, with the
 * assignments in front of the program, and each command string a later word
 * carries is checked as a command line of its own. A command that passes alone
 * still passes behind any program. Only over-refusing is guessed at: an option
 * value that reads as a checked command (`man sudo`) is refused too. A
 * host-modifying script named behind such a program is not read: the hook
 * cannot tell `less fetch-kernel.sh` from a program that runs it.
 * `input` is the segment whose stdin the command behind the program reads, left
 * out for a program that reads it itself (`shellcheck -s bash - <<'EOF'`).
 */
function checkUnlistedProgram(w, inlineEnv, state, input = {}) {
    const cmd = w[0];
    if (ARGUMENT_ONLY_PROGRAMS.has(cmd)) return null;
    const env = Object.entries(inlineEnv).map(([name, value]) => `${name}=${value}`);
    let checked = 0;
    for (let n = 1; n < w.length; n++) {
        spend();
        let refusal = null;
        if (namesCheckedCommand(w[n])) {
            if (++checked > MAX_UNLISTED_INNER) {
                return block(
                    `Blocked: more than ${MAX_UNLISTED_INNER} commands this hook checks behind \`${basename(cmd)}\`, ` +
                        'too many to read. Run them as commands of their own.'
                );
            }
            let start = n;
            while (start > 1 && isAssignment(w[start - 1])) start--;
            // A glob in a path is read as each checked program it may match:
            // `ls /usr/bin/g*` passes as `gh` and `git` alone do.
            for (const name of builtCommandName(w[n])?.globs ?? [w[n]]) {
                refusal = checkSegment(carryInput(input, [...env, ...w.slice(start, n), name, ...w.slice(n + 1)]), state());
                if (refusal) break;
            }
        }
        // A wrapper behind the program is read from its own name, so its options
        // are read too: `prlimit --nofile=64 env -C /tmp git diff` starts git in
        // /tmp, which reading only from `git` on never sees.
        if (!refusal && !namesCheckedCommand(w[n]) && WRAPPERS.has(basename(w[n]))) {
            refusal = checkSegment(carryInput(input, [...env, ...w.slice(n)]), state());
        }
        if (!refusal) {
            for (const text of commandStrings(w[n])) {
                spend();
                const names = (t) => t.split(COMMAND_STRING_SEPARATORS).some((piece) => piece && namesCheckedCommand(piece));
                // Tokenized too, so `$'\x67it'` is read as the `git` it decodes to,
                // and the first word of each command in it as one the shell runs (`* push`).
                const segments = tokenize(text);
                if (
                    !names(text) &&
                    !names(unquoted(text)) &&
                    !segments.flat().some(namesCheckedCommand) &&
                    !segments.some((seg) => seg.length && builtCommandName(seg[0], true) !== null)
                )
                    continue;
                refusal = checkCommand(text, state());
                if (refusal) break;
            }
        }
        if (refusal) {
            return {
                ...refusal,
                reason:
                    `\`${basename(cmd)}\` runs a command that is refused on its own, and bypass and auto modes ` +
                    `prompt for neither, so it is checked as though it stood alone. ${refusal.reason}`,
            };
        }
    }
    return null;
}

/** Whether an exported variable is one a later git, node, just, bats or npx reads as a risk (`NAME+` is `NAME+=`). */
function exportIsWatched(name) {
    const watched = name.replace(/\+$/, '');
    return (
        /^(GIT_CONFIG_|GIT_SSH)/i.test(watched) || WATCHED_ENV.test(watched) || JUST_ENV.test(watched) ||
        BATS_ENV.test(name) || NPM_CONFIG_ENV.test(watched) || NPM_PREFIX_ENV.test(watched)
    );
}

/**
 * T3: whether the command text turns allexport on anywhere: `set -a`, `set -o allexport`, a cluster such as
 * `set -ea`, `shopt -so allexport`, a nested shell started with `-a` (`bash -a -c ...`) or with `-o allexport`,
 * also inside quotes or eval text. Bash exports on run order, not text order (a function body defined before
 * `set -a`, a loop iteration before it), and `set +a` does not take an export back, so once the text turns it
 * on anywhere every watched assignment in the command counts as exported. A word that only looks like the
 * option (`bash x.sh -a`) refuses more, never less.
 */
const ALLEXPORT_TEXT = /(?<![\w-])(?:set|shopt|(?:ba|da|z|k|a)?sh|env)\b[^;&|\n]*?\s[-+][A-Za-z]*a|allexport/;
function mentionsAllexport(command) {
    return ALLEXPORT_TEXT.test(command);
}

/**
 * T3: whether a plain, `read` or `declare` assignment to `name` reaches later commands. Bash keeps the export of
 * a variable that is already exported, so besides allexport it does for one the session exports (this hook
 * inherits the session's environment) and for one this command exported before. The shell that runs the command
 * can export a pager or editor that this hook's own environment lacks, so those always count.
 */
function assignmentIsExported(name, state) {
    if (!exportIsWatched(name)) return false;
    const base = variableName(name);
    return (
        Boolean(state.allexport) ||
        PROGRAM_ENV.has(base) ||
        Object.hasOwn(process.env, base) ||
        Object.hasOwn(state.exportedEnv ?? {}, base)
    );
}

/**
 * T3: records an exported assignment, in any form (`export` and `declare -x` included). The hook does not model
 * subshells, functions or branches that do not run, so this value may never replace the one recorded before it:
 * two that differ are unknown (null), which the checks refuse.
 */
function recordAssigned(name, value, state) {
    const env = (state.exportedEnv ??= {});
    env[name] = Object.hasOwn(env, name) && env[name] !== value ? null : value;
}

/** The watched variables of `env` added to what `state` exports, as state for a command that starts with them. */
function withExports(state, env) {
    const watched = Object.entries(env).filter(([name]) => exportIsWatched(name));
    return watched.length ? { exportedEnv: { ...state.exportedEnv, ...Object.fromEntries(watched) } } : {};
}

// Builtins that may run a trap's action before they are done: EXIT on `exit`, RETURN on `source`.
const RUNS_TRAPS = new Set(['exit', 'source', '.']);

/**
 * T3: a refusal for a command that runs with a variable exported elsewhere on the line, or null. A command may run
 * later than it is written (a function body, a trap action, the next pass of a loop) or be read before the export
 * in front of it (a substitution), so once the line exports a watched variable every command on it is checked again
 * with that variable set. As with allexport, order is not modelled, which refuses more, never less. A variable in
 * front of a function call (`GIT_EXTERNAL_DIFF=x f`) reaches the body the same way, and that body may stand in a
 * text around this one (`f() { git diff; }; eval 'GIT_EXTERNAL_DIFF=x f'`). On a line that sets a trap, one in
 * front of `exit` or `source` reaches the action the same way (`trap 'git diff' EXIT; GIT_EXTERNAL_DIFF=x exit`).
 */
function laterExportRefusal(command, segments, state) {
    const calls = segments.filter((words) => {
        const name = commandWord(words);
        return state.functions.has(name) || (state.trapping && RUNS_TRAPS.has(name));
    });
    const inFront = {};
    for (const words of calls) {
        for (const w of words.slice(0, words.indexOf(commandWord(words))).filter(isAssignment)) {
            recordAssigned(w.slice(0, w.indexOf('=')), w.slice(w.indexOf('=') + 1), { exportedEnv: inFront });
        }
    }
    const later = () => {
        const child = Object.assign(Object.create(state), { rechecking: true }, withExports(state, inFront));
        child.exportedEnv = { ...child.exportedEnv };
        return child;
    };
    if (!Object.keys(later().exportedEnv).length) return null;
    for (const sub of extractSubstitutions(command)) {
        const r = checkCommand(sub, later());
        if (r) return r;
    }
    for (const words of calls.length ? state.knownSegments : segments) {
        const r = checkSegment(words, later());
        if (r) return r;
    }
    return null;
}

/** T3: records an exported GH_REPO. As in recordAssigned(), two values that differ are unknown (null). */
function recordGhRepo(value, state) {
    const known = state.exportedGhRepo;
    state.exportedGhRepo = known === undefined || known === value ? value : null;
}

/** T3: records what a `GH_REPO=` or `GH_REPO+=` word gives the exported variable; other words are ignored. */
function assignGhRepo(word, state) {
    if (word.startsWith('GH_REPO=')) recordGhRepo(word.slice(8), state);
    if (word.startsWith('GH_REPO+=')) recordGhRepo((state.exportedGhRepo ?? '') + word.slice(9), state);
}

/**
 * T3: an exported GH_REPO stays exported when assigned again without `export`, and under allexport every
 * assignment is exported; otherwise one never exported does not reach gh.
 */
function reassignGhRepo(word, state) {
    if (state.allexport || state.exportedGhRepo !== undefined) assignGhRepo(word, state);
}

/** T3: an exported GH_REPO that is unset, un-exported or set by `read` and the like is unknown (null). */
function loseGhRepo(state) {
    if (state.exportedGhRepo !== undefined) state.exportedGhRepo = null;
}

// A quoted string bash takes as written, and a word of such strings and plain characters.
const PLAIN_QUOTED = String.raw`'[^'\n]*'|"[^"$\x60\\\n]*"`;
const PLAIN_WORD = String.raw`(?:${PLAIN_QUOTED}|[^\s;&|()<>'"\x60$#\\])*`;
const COMMENT = String.raw`(?:(?<![^\s;])#[^\n]*)?`;
// A comment is matched only up to its newline: one that could also end at a `;` inside it would give the
// repeat below two ways to read each line, and the search time would double with every such line.
// A command that cannot open a subshell, a group, a branch, a loop, a list or a here-document.
const PLAIN_COMMAND =
    String.raw`(?![ \t]*(?:if|for|while|until|case|select|function|coproc|time|!)(?![^\s;]))` +
    String.raw`(?:${PLAIN_QUOTED}|<<<|[^;&|(){}<>'"\x60$#\n\\])*`;
const LEADING_GH_EXPORT = new RegExp(
    String.raw`^(?:${PLAIN_COMMAND}(?:[;\n]|(?<![^\s;])#[^\n]*\n))*[ \t]*(?:export|(?:declare|typeset)[ \t]+-x)` +
        String.raw`(?:[ \t]+[A-Za-z_]\w*\+?=${PLAIN_WORD})*?[ \t]+GH_REPO\+?=${PLAIN_WORD}` +
        String.raw`(?:[ \t]+[A-Za-z_]\w*\+?=${PLAIN_WORD})*[ \t]*(?:$|[;\n]|&&|${COMMENT}\n)`
);
// A `&` that is not part of `&&` or a redirection puts the list before it in a subshell.
const BACKGROUND = /(?<![&<>])&(?![&>])/;

/**
 * T3: whether the command text exports GH_REPO where it certainly reaches the commands that follow: at its
 * start, after plain commands only. An export in a subshell, a function or a branch may never reach gh, which
 * then resolves the repository itself (the upstream parent of a fork).
 */
function exportsGhRepoFirst(command) {
    return LEADING_GH_EXPORT.test(command) && !BACKGROUND.test(command);
}

/** The variable a `read`/`printf -v`/`for`-style operand assigns: its name without a subscript, or null for an option. */
function assignedVariable(operand) {
    const m = /^([A-Za-z_][A-Za-z0-9_]*)/.exec(operand);
    return m ? m[1] : null;
}

/** The cwdMoved value for write checks: 'hooks' once the shell may sit in .git/hooks. */
function movedKind(state, moved) {
    return state.cwdInHooks ? 'hooks' : moved || Boolean(state.cwdMoved);
}

// ---------------------------------------------------------------------------
// Text fed to a shell on stdin (#491)
// ---------------------------------------------------------------------------

// The most text `echo` and `printf` may print into one shell. A printf format
// repeats for the remaining arguments, so a short command can print more than
// Node can hold, and a hook that dies lets the command run.
const MAX_PRINTED = 65536;

// Programs whose arguments can name a shell (`rg bash`, `bat -l bash`) while
// their stdin is only searched or shown, so it is not read as that shell's.
const STDIN_IS_DATA = new Set(['rg', 'bat']);

// A script operand that is stdin under another name.
const STDIN_FILES = new Set(['/dev/stdin', '/dev/fd/0', '/proc/self/fd/0']);

/** Give the segment `to` the stdin of `from`: a program in front of a shell (`setarch x86_64 sh`) hands it on. */
function carryInput(from, to) {
    const { pipedFrom, subshellLine, stdinFrom, hereString, heredocBody } = from;
    return Object.assign(to, { pipedFrom, subshellLine, stdinFrom, hereString, heredocBody });
}

/**
 * True when a shell with these arguments reads its program from stdin: it has
 * no script operand, has -s (the operands are then $1...), or the operand is
 * stdin itself. The name in `bash -o pipefail` is an option's value, not a script.
 */
function readsProgramFromStdin(args) {
    if (args.every((a) => a.startsWith('-'))) return true;
    let i = 0;
    for (; i < args.length; i++) {
        const a = args[i];
        if (a === '--' || a === '-') {
            i++;
            break;
        }
        if (!/^[-+]/.test(a)) break;
        if (/^-[a-zA-Z]*s/.test(a)) return true;
        if (a === '--rcfile' || a === '--init-file' || (/[oO]$/.test(a) && !a.startsWith('--'))) i++;
    }
    return i >= args.length || STDIN_FILES.has(args[i]);
}

/** True when `source` (or `.`) with these arguments runs what it reads on stdin. */
function sourcesStdin(args) {
    return STDIN_FILES.has(args[0] === '--' ? args[1] : args[0]);
}

/**
 * The segments of the text a here-string or here-document gives `source /dev/stdin`. It runs in this shell, as
 * eval text does, so a directory change in it moves the shell. What a pipe feeds `source` runs in a subshell.
 */
function sourcedSegments(words) {
    const at = words.findIndex((w) => w === 'source' || w === '.');
    if (at === -1 || !sourcesStdin(words.slice(at + 1))) return [];
    return [words.heredocBody, words.hereString].filter((t) => t !== undefined).flatMap((t) => tokenize(t));
}

/**
 * The index in `w`, whose first word is the wrapper `cmd`, of the command it runs, or -1.
 * wrapperTarget() reads a -v anywhere in `command ...` as the lookup form, so
 * `command -p printf -v HOME 1` looks like a lookup. Only command's own leading
 * options decide; its target is the first word after them.
 */
function wrappedIndex(cmd, w) {
    const idx = wrapperTarget(w);
    if (cmd !== 'command' || idx !== -1) return idx;
    let k = 1;
    while (k < w.length && /^-[a-zA-Z]+$/.test(w[k]) && !/[vV]/.test(w[k])) k++;
    if (w[k] === '--') k++;
    else if (/^-[a-zA-Z]+$/.test(w[k] ?? '')) return -1; // `command -v NAME` is a lookup
    return k < w.length ? k : -1;
}

/**
 * A segment without the assignments, reserved words and wrappers in front of
 * its command: `{ FOO=1 command echo x` is read as `echo x`.
 */
function barePrinter(words) {
    let w = words.slice();
    for (;;) {
        spend();
        while (w.length && (isAssignment(w[0]) || KEYWORDS.has(w[0]) || w[0] === 'coproc')) w.shift();
        const cmd = basename(w[0] ?? '');
        if (!WRAPPERS.has(cmd)) return w;
        w = expandWrapperOptions(cmd, w);
        const idx = wrappedIndex(cmd, w);
        if (idx === -1) return [];
        w = w.slice(idx);
    }
}

// A `)`, any redirections of the subshell, then a pipe (not `||`). The target is
// taken whole (lookahead and \1): if it could give digits back to the next \d*,
// `)>11>11...` with no pipe would backtrack exponentially, past any spend().
const PIPED_PAREN = /\)(?:\s*\d*(?:>&|&>|>>?|<)\s*(?=([^\s|;&()<>]+))\1)*\s*\|(?!\|)/;

/** Note on each segment what pipeFeeders() needs to know about its line. */
function markPipedGroups(command, segments) {
    const subshellPiped = PIPED_PAREN.test(command.replace(/\\\n/g, ''));
    segments.forEach((words, at) => {
        if (words.every((w) => GROUP_CLOSERS.has(w))) Object.assign(words, { line: segments, at });
        if (subshellPiped) words.subshellLine = segments;
    });
}

/**
 * The segments whose output the shell segment `words` may read through a pipe.
 * When one of them closes a group (`{ ...; }`, `if ...; fi`, `done`), every
 * earlier segment in the line is one too: where the group began is not tracked,
 * as in spreadGroupRedirects(). The reader records no pipe after a `)`, so in a
 * line that pipes a subshell every segment is one.
 */
function pipeFeeders({ pipedFrom, subshellLine }) {
    const feeders = new Set(subshellLine);
    let groupEnd = 0;
    let line;
    for (let p = pipedFrom; p; p = p.pipedFrom) {
        spend();
        feeders.add(p);
        if (p.line && p.at > groupEnd) ({ line, at: groupEnd } = p);
    }
    for (let k = 0; k < groupEnd; k++) feeders.add(line[k]);
    return [...feeders];
}

function tooMuchPrinted() {
    return new OverBudget(
        `Blocked: this command prints more than ${MAX_PRINTED} characters into a shell, too much to check. ` +
            'Put the commands in a script file, or run them as commands of their own.'
    );
}

/** Text with the one-letter backslash escapes that printf and `echo -e` decode replaced. */
const decodeEscapes = (text) => text.replace(/\\([\s\S])/g, (all, c) => ANSI_C_ESCAPES[c] ?? all);

/**
 * What `printf FORMAT ARGS...` prints, closely enough to read the commands in
 * it: each conversion prints its argument as written, and the format repeats
 * while arguments remain, as the shell does it.
 */
function printfOutput(format, args) {
    const template = decodeEscapes(format);
    let used = 0;
    let printed = '';
    let before;
    do {
        spend();
        before = used;
        printed += template.replace(/%(?:%|([-+ #0-9.*]*)([a-zA-Z]))/g, (all, flags, type) => {
            if (all === '%%') return '%';
            used += flags.split('*').length - 1; // each `*` takes an argument as a width
            const value = args[used++] ?? '';
            return type === 'b' ? decodeEscapes(value) : value;
        });
        if (printed.length > MAX_PRINTED) throw tooMuchPrinted();
    } while (used > before && used < args.length);
    return printed;
}

/**
 * What an `echo` or `printf` segment prints, as `{ text, operands }`, or null
 * for any other command. `echo` keeps every word after its own leading
 * -n/-e/-E, since a later one is an option of the printed command. `operands`
 * is printf's arguments without the format, read on their own as well, so a
 * format that would hide them (`'# %s'`) refuses no less.
 */
function printedBy(segment) {
    const [name = '', ...rest] = barePrinter(segment);
    if (basename(name) === 'echo') {
        let escapes = false;
        while (/^-[neE]+$/.test(rest[0] ?? '')) escapes = rest.shift().includes('e') || escapes;
        const text = rest.join(' ');
        return { text: escapes ? decodeEscapes(text) : text };
    }
    if (basename(name) !== 'printf') return null;
    if (rest[0] === '--') rest.shift();
    // `printf -v NAME FORMAT` prints nothing, but it is read as though it did: that can only refuse more.
    if (rest[0] === '-v') rest.splice(0, 2);
    const [format = '', ...args] = rest;
    return { text: printfOutput(format, args), operands: args.filter((a) => !a.startsWith('-')).join(' ') };
}

/**
 * The texts the command line feeds a shell that reads its program from stdin:
 * its own here-document and here-string, those of the commands piped into it
 * (`cat <<'EOF' | bash`), and what `echo` and `printf` print into it. The shell
 * reads them one after another, so with several the whole is one more text
 * (`{ echo 'cd /tmp'; echo 'git diff -- x .env'; } | sh`).
 */
function fedTexts(words, feeders) {
    const program = [];
    const alone = [];
    let printedLength = 0;
    for (const segment of new Set([words, ...feeders])) {
        const printed = printedBy(segment);
        printedLength += printed?.text.length ?? 0;
        if (printedLength > MAX_PRINTED) throw tooMuchPrinted();
        program.push(...[segment.heredocBody, segment.hereString, printed?.text].filter((t) => t !== undefined));
        if (printed?.operands) alone.push(printed.operands);
    }
    if (program.length > 1) alone.push(program.join('\n'));
    return [...program, ...alone];
}

/** True when the stdin a command runs as its program holds a host-modifying script (`cat fetch-kernel.sh | bash`). */
function readsHostScriptOnStdin({ stdinFrom, hereString }, feeders) {
    // `bash <<< "$(cat fetch-kernel.sh)"`: the here-string expands to the host-modifying script.
    const hereReads = hereString !== undefined && extractSubstitutions(hereString).some(readsHostScript);
    return hereReads || (stdinFrom !== undefined && isHostScript(stdinFrom)) || feeders.some(segmentReadsHostScript);
}

function checkSegment(words, state) {
    spend();
    for (const out of words.outs ?? []) {
        const r = checkWriteTarget(out, state.cwdInCerts, movedKind(state, false));
        if (r) return r;
    }
    const { stdinFrom } = words;
    let w = words.slice();
    const inlineEnv = {};
    // Set once the segment runs through xargs: xargs appends words it reads at
    // run time, so no argument check below sees the real command line.
    let xargsFed = false;
    // C1: the working directory may differ from the checkout root.
    let moved = Boolean(state.cwdMoved);
    // C2: ...and may be outside the checkout.
    let left = Boolean(state.cwdLeft);
    // `env -u GH_REPO`, `env -i` and `exec -c` run their command without GH_REPO. A value env sets itself
    // is added to inlineEnv after this.
    const dropGhRepo = () => {
        delete inlineEnv.GH_REPO;
        delete inlineEnv['GH_REPO+'];
        state = Object.assign(Object.create(state), { exportedGhRepo: undefined, ghRepoSure: undefined });
    };
    // The GH_REPO this command runs with: one in front of it, else the exported one. null is unknown,
    // as is an export that may not have run.
    const ghRepo = () => {
        const exported = state.exportedGhRepo === undefined || state.ghRepoSure ? state.exportedGhRepo : null;
        const base = inlineEnv.GH_REPO ?? exported;
        // `GH_REPO+=-x gh ...` appends to the repository gh would otherwise use; unknown stays unknown.
        const appended = inlineEnv['GH_REPO+'];
        return appended === undefined || base === null ? (base ?? null) : `${base ?? ''}${appended}`;
    };
    // A command checked inside this one (`bash -c`, `eval`) gets that value too. One that has no sure
    // export yet looks for its own in its text.
    const passed = () => ({
        ghRepoSure: state.ghRepoSure || undefined,
        ...(inlineEnv.GH_REPO === undefined && inlineEnv['GH_REPO+'] === undefined
            ? {}
            : { exportedGhRepo: ghRepo(), ghRepoSure: true }),
        // T3: `GIT_EXTERNAL_DIFF=x bash -c 'git diff'`: the text starts with the variables in front of it.
        ...withExports(state, inlineEnv),
    });
    for (;;) {
        while (w.length && (isAssignment(w[0]) || KEYWORDS.has(w[0]) || w[0] === 'function' || w[0] === 'coproc')) {
            if (isAssignment(w[0])) {
                const eq = w[0].indexOf('=');
                inlineEnv[w[0].slice(0, eq)] = w[0].slice(eq + 1);
            }
            // `function NAME { CMD; }`: the body follows the name. `coproc NAME { CMD; }`
            // names a compound command; `coproc CMD` runs CMD.
            if (w[0] === 'function' || (w[0] === 'coproc' && w[2] === '{')) w.shift();
            w.shift();
        }
        if (!w.length) {
            // Only assignments: they set shell variables, and an exported one keeps its export.
            const name = Object.keys(inlineEnv).find((k) => k.includes('GIT_CONFIG'));
            if (name !== undefined) return blockSettingsEnvOverwrite(`${name}=${inlineEnv[name]}`);
            // T7: `HOME=planted;` / `PATH=planted:$PATH;` reach every later git.
            const reach = Object.keys(inlineEnv).find((k) => CONFIG_REACH_ENV.test(k));
            if (reach !== undefined) return blockConfigReach(`${reach}=${inlineEnv[reach]}`);
            const opts = Object.keys(inlineEnv).find((k) => SHELLCHECK_ENV.test(k));
            if (opts !== undefined) return blockShellcheckEnv(`${opts}=${inlineEnv[opts]}`);
            // T3: one that is exported (`set -a`, or an exported variable) is recorded as `export` does.
            for (const [name, value] of Object.entries(inlineEnv)) {
                if (assignmentIsExported(name, state)) recordAssigned(name, value, state);
                reassignGhRepo(`${name}=${value}`, state);
            }
            return null;
        }
        // A name the shell builds (#171): braces are refused, since the words
        // they add are not modelled here; a wildcard is read as the one
        // checked program it can match, so `/usr/bin/g?t diff` and `g?t diff`
        // are `git diff`.
        const built = builtCommandName(w[0], true);
        if (built?.braces || built?.globs.length > 1) {
            return block(
                `Blocked: \`${w[0]}\` is a command name the shell expands (brace groups, or a wildcard in a path) ` +
                    'before it runs it, and it can expand to a command this hook checks only when the name is ' +
                    'spelled out. Spell the command name out.'
            );
        }
        if (built) w = [built.globs[0], ...w.slice(1)];
        const cmd = basename(w[0]);
        if (PRIVILEGE.has(cmd)) {
            return block(`Blocked: \`${cmd}\` (privilege escalation) is never run by agents in this repository.`);
        }
        if (!WRAPPERS.has(cmd)) break;
        w = expandWrapperOptions(cmd, w);
        // `env -S 'gh pr create'` / `--split-string=...` runs a command string.
        // Only env's own leading options and NAME=value words are scanned; the
        // wrapped command's arguments (e.g. `--title -Sx`) are not env options.
        if (cmd === 'env') {
            for (let k = 1; k < w.length; k++) {
                const a = w[k];
                // T8: `BASH_FUNC_name%%=() {...}` is no shell identifier, so only env can set it.
                if (a.startsWith('BASH_FUNC_')) {
                    return block(
                        `Blocked: \`env ${a}\` defines a shell function that bash imports, so a script such as bats ` +
                            'runs it in place of the command it names. Run commands with the environment you already have.'
                    );
                }
                if (isAssignment(a)) continue;
                if (!a.startsWith('-')) break; // first word of the wrapped command
                if (a === '-C' || a === '--chdir' || /^-C./.test(a) || a.startsWith('--chdir=')) moved = left = true;
                // T6: `env -u GIT_CONFIG_COUNT git ...` removes the GIT_CONFIG_*
                // settings env (.claude/settings.json) for the command it runs.
                const unsetName =
                    a === '-u' || a === '--unset'
                        ? (w[k + 1] ?? '')
                        : /^-u./.test(a)
                          ? a.slice(2)
                          : a.startsWith('--unset=')
                            ? a.slice(8)
                            : undefined;
                if (unsetName !== undefined && removesSettingsEnv(unsetName)) {
                    return blockSettingsEnvRemoval(`env -u ${unsetName}`);
                }
                if (unsetName === 'GH_REPO') dropGhRepo();
                // `env -i` / `--ignore-environment` / a lone `-` drop the whole
                // environment, the settings env with it; git is refused below.
                if (a === '-i' || a === '--ignore-environment' || a === '-') {
                    state = Object.assign(Object.create(state), { envCleared: true });
                    dropGhRepo();
                }
                if (['-u', '--unset', '-C', '--chdir', '-a', '--argv0'].includes(a)) {
                    k++;
                    continue;
                }
                let script = null;
                let rest = k + 1;
                if (a === '-S' || a === '--split-string') {
                    script = w[k + 1] ?? '';
                    rest = k + 2;
                } else if (a.startsWith('--split-string=')) script = a.slice(15);
                else if (/^-S./.test(a)) script = a.slice(2);
                if (script === null) continue;
                // Check the string on its own, then as the head of the command
                // that still has the remaining words appended.
                const st = Object.assign(Object.create(state), passed(), moved ? { cwdMoved: true, cwdLeft: left } : {});
                const alone = checkCommand(script, st);
                if (alone) return alone;
                const head = tokenize(script).flat();
                // An option at the start of the string is an env option
                // (`env --split-string '-i git log'`), so check it with env in front.
                if (head.length && head[0].startsWith('-')) head.unshift('env');
                return checkSegment(carryInput(words, [...head, ...w.slice(rest)]), st);
            }
        }
        // T6: bash's `exec -c` clears the environment just as `env -i` does.
        // The options are already one letter each (`exec -cl` is `-c -l`).
        if (cmd === 'exec') {
            // `exec <.env` and `exec 3<.env` keep the file open as stdin (or a
            // descriptor) for every later reader in the shell, so it is refused
            // here whether or not a command follows.
            const open = checkSecretRead('exec', [], stdinFrom);
            if (open) return open;
            for (let k = 1; k < w.length && w[k].startsWith('-') && w[k] !== '--'; k++) {
                if (w[k] === '-a') k++;
                else if (w[k] === '-c') {
                    state = Object.assign(Object.create(state), { envCleared: true });
                    dropGhRepo();
                }
            }
        }
        // Look through the wrapper to the command it runs: skip its own options
        // (and their values), NAME=value words, and operands such as timeout's duration.
        const idx = wrappedIndex(cmd, w);
        for (const x of w.slice(1, idx === -1 ? w.length : idx)) {
            if (isAssignment(x)) {
                const eq = x.indexOf('=');
                inlineEnv[x.slice(0, eq)] = x.slice(eq + 1);
            }
        }
        if (idx === -1) return null;
        // C1: chroot changes to its new root, nsenter can enter another mount
        // namespace or working directory, unshare -w/--wd/-R/--root moves too.
        if (cmd === 'chroot' || cmd === 'nsenter') moved = left = true;
        if (cmd === 'unshare' && w.slice(1, idx).some((a) => /^(?:-[wR]|--wd|--root)(?:=|$)|^-[wR]./.test(a))) moved = left = true;
        // `watch CMD...` joins its words and runs them with `sh -c` (with -x it runs
        // them directly; the words are also looked through below, so both readings
        // are checked). `flock FILE -c CMD` runs CMD with `sh -c`.
        const inner = () => Object.assign(Object.create(state), passed(), moved ? { cwdMoved: true, cwdLeft: left } : {});
        if (cmd === 'watch') {
            const r = checkCommand(w.slice(idx).join(' '), inner());
            if (r) return r;
        } else if (cmd === 'flock' && (w[idx] === '-c' || w[idx] === '--command')) {
            return checkCommand(w[idx + 1] ?? '', inner());
        }
        if (cmd === 'xargs') xargsFed = true;
        w = w.slice(idx);
    }

    const cmd = basename(w[0]);
    const args = w.slice(1);
    // T7: `HOME=planted git diff`, `env PATH=planted:$PATH git log`.
    const reach = Object.keys(inlineEnv).find((k) => CONFIG_REACH_ENV.test(k));
    if (reach !== undefined) return blockConfigReach(`${reach}=${inlineEnv[reach]} ${cmd}`);
    // S1: `SHELLCHECK_OPTS=-a shellcheck ...`, `env SHELLCHECK_OPTS=./.env shellcheck x.sh`.
    const opts = Object.keys(inlineEnv).find((k) => SHELLCHECK_ENV.test(k));
    if (opts !== undefined) return blockShellcheckEnv(`${opts}=${inlineEnv[opts]} ${cmd}`);
    // C1 (checkCommand has usually set this already for the whole command line).
    if (CHDIR.has(cmd)) {
        state.cwdMoved = true;
        return null;
    }
    // `printf '%s\n' --output=FILE | xargs git log` and
    // `printf '%s\n' +n -c CMD | xargs bash -n` reach git and bash with
    // options this hook never sees, under the git log and bash -n allow rules.
    // The same holds for the pre-approved programs that print the files they
    // read: `echo ~/.pypirc | xargs shellcheck` and `xargs shellcheck <<<'../x'`
    // hand them a file that no word in the line names.
    if (xargsFed && (cmd === 'git' || cmd === 'node' || cmd === 'nodejs' || SHELLS.has(cmd) || SECRET_PRINTERS.has(cmd))) {
        return block(
            `Blocked: \`xargs ${cmd}\`; xargs adds arguments read at run time, so this hook cannot check the ` +
                `${cmd} command line the allow rules pre-approve. Write the ${cmd} command out in full instead.`
        );
    }
    // Nested analysis (`bash -c '...'`, `eval`) sees the same exported state, but
    // anything it exports stays inside it, as in a real subshell.
    // A directory change (env -C) carries into it.
    const nested = (extra = {}) =>
        Object.assign(Object.create(state), passed(), moved ? { cwdMoved: true, cwdLeft: left } : {}, extra);
    // `eval` and `trap` run their text in this shell, so an export or a change to GH_REPO there outlives it.
    const inThisShell = (text, extra) => {
        const child = nested(extra);
        child.exportedEnv = { ...child.exportedEnv };
        const before = child.exportedGhRepo;
        const r = checkCommand(text, child);
        if (child.exportedGhRepo !== before) {
            state.exportedGhRepo = state.exportedGhRepo === undefined ? child.exportedGhRepo : null;
        }
        for (const [name, value] of Object.entries(child.exportedEnv)) recordAssigned(name, value, state);
        return r;
    };

    const unexports = args.some((a) => (cmd === 'export' && /^-[a-zA-Z]*n/.test(a)) || /^\+[a-zA-Z]*x/.test(a));
    // T6: `export -n NAME` and `declare +x NAME` un-export NAME, and an operand
    // that assigns (`declare GIT_CONFIG_COUNT=0`, `readonly ...`) overwrites it.
    // An export (`export NAME=`, `declare -x NAME=`) is recorded below instead,
    // and the git that follows is refused by checkGit().
    if (['export', 'declare', 'typeset', 'local', 'readonly'].includes(cmd)) {
        const exports = cmd === 'export' || args.some((a) => /^-[a-zA-Z]*x/.test(a));
        for (const a of args) {
            if (a.startsWith('-') || a.startsWith('+')) continue;
            const eq = a.indexOf('=');
            if (!exports && eq !== -1 && a.slice(0, eq).includes('GIT_CONFIG')) return blockSettingsEnvOverwrite(`${cmd} ${a}`);
            // T7: `export HOME=planted`, `declare PATH=planted:$PATH`.
            if (eq !== -1 && CONFIG_REACH_ENV.test(a.slice(0, eq))) return blockConfigReach(`${cmd} ${a}`);
            // S1: `export SHELLCHECK_OPTS=-a` reaches every later shellcheck.
            if ((eq !== -1 || exports) && SHELLCHECK_ENV.test(eq === -1 ? a : a.slice(0, eq))) {
                return blockShellcheckEnv(`${cmd} ${a}`);
            }
            if (unexports && variableName(eq === -1 ? a : a.slice(0, eq)) === 'GH_REPO') loseGhRepo(state);
            if (unexports && removesSettingsEnv(eq === -1 ? a : a.slice(0, eq))) {
                const flags = args.filter((o) => o.startsWith('-') || o.startsWith('+'));
                return blockSettingsEnvRemoval([cmd, ...flags, a].join(' '));
            }
            // `declare -n r=HOME; r=/tmp` assigns HOME through the reference.
            const nameref = cmd !== 'export' && cmd !== 'readonly' && args.some((o) => /^-[a-zA-Z]*n/.test(o));
            // With no target here, a later `r=HOME` or `for r in HOME` picks one. -p only prints,
            // but after a name it is just a bad name and the reference is still made.
            if (nameref && eq === -1 && !leadingOptions(args).some((o) => /^-[a-zA-Z]*p/.test(o))) {
                return block(
                    `Blocked: \`${cmd} -n ${a}\` makes a reference with no target, so this hook cannot know which variable ` +
                        `a later assignment through it changes. Name the target (\`${cmd} -n ${a}=name\`).`
                );
            }
            if (nameref && eq !== -1) {
                const target = a.slice(eq + 1);
                // `declare -n r=HO; declare -n r+=ME` appends to the target's name, and only the piece is seen here.
                if (a.slice(0, eq).endsWith('+')) {
                    return block(
                        `Blocked: \`${cmd} -n ${a}\` appends to the name a reference points at, so this hook cannot know which ` +
                            `variable a later assignment through it changes. Name the whole target (\`${cmd} -n name=target\`).`
                    );
                }
                if (CONFIG_REACH_ENV.test(variableName(target))) return blockConfigReach(`${cmd} -n ${a}`);
                if (removesSettingsEnv(target)) return blockSettingsEnvOverwrite(`${cmd} -n ${a}`);
                // `declare -n r=n; r=HOME=5` is arithmetic when n is an integer variable.
                if (state.integers?.has(variableName(target))) return blockIntegerInput(`${cmd} -n ${a}`);
            }
        }
    }
    // `for r in HOME` over a reference points it at each word in turn.
    if (cmd === 'for' && args.length && loopsOverNameref(args[0], state.namerefs ?? new Set())) {
        return block(
            `Blocked: \`for ${args[0]}\` over a reference (\`declare -n\`) points it at each word in turn, so a later ` +
                'assignment through it can change any variable. Use another loop variable.'
        );
    }
    // T6, T7: `read HOME`, `printf -v PATH`, `let GIT_CONFIG_COUNT=0`, `for HOME in ...`.
    for (const name of assignedNames(cmd, args)) {
        const r = checkAssigned(name, `${cmd} ${name}`);
        if (r) return r;
        // `printf -va[HOME=1] x` and `wait -p a[HOME=1]` assign through a subscript too
        const open = name.indexOf('[');
        if (open !== -1) {
            const text = name.includes(']') ? name : args.slice(args.indexOf(name)).join(' ');
            const s = subscriptRefusal(text, open + 1, `${cmd} ${name}`);
            if (s) return s;
        }
    }
    // T3: `read`, `printf -v`, `for`, `mapfile`, `getopts` and the like keep or give the export the same way.
    for (const name of assignedNames(cmd, args)) {
        const v = assignedVariable(name);
        // under allexport this exports GH_REPO even where nothing did before
        if (v === 'GH_REPO') state.allexport ? recordGhRepo(null, state) : loseGhRepo(state);
        if (v !== null && assignmentIsExported(v, state)) (state.exportedEnv ??= {})[v] = null;
    }
    // `unset GIT_CONFIG_COUNT` removes the settings env for every later command,
    // and so do `unset ${!GIT_CONFIG@}` and `v=GIT_CONFIG_COUNT; unset $v`.
    if (cmd === 'unset') {
        const name = args.find(removesSettingsEnv);
        if (name !== undefined) return blockSettingsEnvRemoval(`unset ${name}`);
        if (args.includes('GH_REPO')) loseGhRepo(state);
    }
    if (
        cmd === 'export' ||
        (['declare', 'typeset', 'local'].includes(cmd) && args.some((a) => /^-[a-zA-Z]*x/.test(a))) ||
        // T3: under allexport every one of these exports what it assigns, `-x` or not.
        (state.allexport && ['declare', 'typeset', 'local', 'readonly'].includes(cmd))
    ) {
        for (const a of args) {
            if (a.startsWith('-') || a.startsWith('+')) continue;
            // `export -n NAME=value` assigns without exporting
            if (!unexports) assignGhRepo(a, state);
            // `export GH_REPO` without a value exports one set earlier: unknown, unless already recorded
            if (!unexports && a === 'GH_REPO') state.exportedGhRepo ??= null;
            // (PATH is not tracked: this repository has no stub exemption.)
            // `export NAME` without a value exports an earlier assignment: value unknown (null).
            const eq = a.indexOf('=');
            // `export NAME+=value` appends: it is kept as `NAME+`, which riskyEnv() reads as NAME.
            const name = eq === -1 ? a : a.slice(0, eq);
            if (exportIsWatched(name)) recordAssigned(name, eq === -1 ? null : a.slice(eq + 1), state);
        }
        return null;
    }
    // T3: without -x these still change a variable that is already exported. Only an operand with a value
    // does: `declare -p GIT_EDITOR` prints it.
    if (['declare', 'typeset', 'local', 'readonly'].includes(cmd)) {
        for (const a of args.filter(isAssignment)) {
            reassignGhRepo(a, state);
            const eq = a.indexOf('=');
            const name = a.slice(0, eq);
            if (assignmentIsExported(name, state)) recordAssigned(name, a.slice(eq + 1), state);
        }
    }
    // K1: before the gh, git and node rules, which return early.
    const writeBlock =
        checkWriteCommand(cmd, args, state.cwdInCerts, movedKind(state, moved)) ??
        checkCertsOperands(cmd, args, state.cwdInCerts) ??
        (xargsFed ? checkXargsCerts(cmd, args, words, state.cwdInCerts) : null);
    if (writeBlock) return writeBlock;
    if (cmd === 'gh') {
        return checkGh(args, ghRepo());
    }
    if (cmd === 'git') {
        if (state.linking && gitChangesFolder(args)) {
            return block(
                'Blocked: `git -C DIR` on a line that also runs ln, mv or cp: DIR may have become a link out of the checkout ' +
                    "by the time git runs, and git then reads that folder's repository and configuration, which can make " +
                    'it run a program.' + LINKING_HINT
            );
        }
        const refusal = checkGit(args, inlineEnv, state.exportedEnv ?? {});
        if (refusal) return refusal;
        if (state.envCleared) {
            return block(
                'Blocked: `env -i` (`--ignore-environment`, a lone `-`) and `exec -c` run git without the GIT_CONFIG_* ' +
                    'settings env in .claude/settings.json that stops a committed repository folder from running a ' +
                    'program. Run git without clearing the environment.'
            );
        }
        // `$HOME` and `${HOME}` (and `~`, `$PWD/..`, `$OLDPWD`, `$TMPDIR`) in an operand
        // name a file outside the checkout once the shell expands them, and git then reads it as a
        // plain file (`git diff -- "$HOME/.bashrc" README.md`).
        const homeOperand = args.find((a) => HOME_OPERAND.test(a));
        if (homeOperand !== undefined) {
            return block(
                `Blocked: \`git ... ${homeOperand}\` names a file under the home folder or another folder outside this checkout ` +
                    '($PWD/.., $OLDPWD, $TMPDIR); the shell expands it ' +
                    'before git runs, and git reads a file outside a repository as a plain file. Name files inside the checkout.'
            );
        }
        // C2: the operand checks read paths against the checkout, and outside
        // any repository `git diff A B` is a plain-file read of both.
        if (left || state.cwdLeft) return refuseLeftCheckout(`git ${args.join(' ')}`, state.linking);
        const dir = gitChdirLeaves(args, moved);
        if (dir !== null) return refuseLeftCheckout(`git -C ${dir}`);
        // S1: `git diff /dev/null .env` and `git log --stdin <.env` print the file.
        return checkGitSecretRead(args, stdinFrom, words.outs) ?? checkGitFileWrite(args, words.outs);
    }
    if (cmd === 'node' || cmd === 'nodejs') {
        const r = checkNode(cmd, args, { ...(state.exportedEnv ?? {}), ...inlineEnv });
        return r ?? (moved && args.includes('--test') ? refuseMovedCwd(`${cmd} --test`) : null);
    }
    if (isHostScript(w[0])) return blockHostScript(`Running ${w[0]}`);
    if (cmd === 'source' || cmd === '.') {
        if (args.some(isHostScript)) return blockHostScript(`Sourcing ${args.find(isHostScript)}`);
        // `source /dev/stdin <<< 'git log --output=x'` runs that text in this shell, as eval does.
        if (!sourcesStdin(args)) return null;
        const feeders = pipeFeeders(words);
        if (readsHostScriptOnStdin(words, feeders)) return blockHostScript(`\`${cmd}\` reading a host-modifying script on stdin`);
        const outs = words.outs ?? [];
        for (const text of fedTexts(words, feeders)) {
            const r = inThisShell(text, outs.length ? { carriedRedirects: { outs } } : {});
            if (r) return r;
        }
        return null;
    }
    if (cmd === 'find') return checkFindExec(args, Object.assign(Object.create(state), passed()), moved, left);
    if (SHELLS.has(cmd)) {
        // `bash -n` is pre-approved in .claude/settings.json because -n parses a
        // script without running it, but a later `+n` or `+o noexec` turns -n off
        // again: `bash -n +n -c 'cmd'` runs cmd with no prompt. Refuse any word
        // beginning with + in a -n invocation, and any word bash could rewrite
        // into one first (`{+,+}n`, `?n` beside a file named +n, `$X`).
        if (args.some((a) => /^-[a-zA-Z]*n[a-zA-Z]*$/.test(a))) {
            const bad = args.find((a) => a.startsWith('+') || /[{}*?[$`]/.test(a));
            if (bad !== undefined) {
                return block(
                    `Blocked: \`${cmd} -n ... ${bad}\`; -n only parses a script, and +n or +o noexec turns that off ` +
                        'so the command would run under the syntax-check allow rule. Check syntax with `bash -n FILE` only; ' +
                        'run a script as itself so the permission rules see it.'
                );
            }
        }
        let scripts;
        if (cmd === 'fish') {
            // fish takes code from -c/--command and -C/--init-command (each may repeat,
            // with the value attached or in the next word); every one of them runs.
            scripts = fishScripts(args);
        } else {
            const c = args.findIndex((a) => /^-[a-zA-Z]*c[a-zA-Z]*$/.test(a));
            // The script is the first non-option word after -c (`sh -c -- 'cmd'`, `sh -c -x 'cmd'`).
            const script = c === -1 ? undefined : args.slice(c + 1).find((a) => !a.startsWith('-'));
            scripts = script === undefined ? [] : [script];
        }
        if (scripts.length) {
            for (const script of scripts) {
                // `bash -c "$(cat fetch-kernel.sh)"`: the whole script text is the host-modifying script.
                if (/^\$\([\s\S]*\)$|^`[\s\S]*`$/.test(script.trim()) && extractSubstitutions(script).some(readsHostScript)) {
                    return blockHostScript(`\`${cmd} -c\` reading a host-modifying script`);
                }
                const r = checkCommand(script, nested());
                if (r) return r;
            }
            // A -c after the first operand is only a positional parameter: the operand is the script file.
            if (leadingCIndex(args) !== -1) {
                // K1: `bash -n -c SCRIPT >FILE` still matches the pre-approved `bash -n`, so it writes no file either.
                if (cmd === 'bash' && args.some((a) => /^-[a-zA-Z]*n[a-zA-Z]*$/.test(a))) {
                    const written = checkApprovedFileWrite('bash -n', words.outs);
                    if (written) return written;
                }
                return null;
            }
        }
        // S1: without -c the shell reads its script from an operand, an option's
        // file (--rcfile) or stdin, and prints each line it cannot parse
        // (`line 1: \`API_TOKEN=abc ...'`), `bash -n` included.
        const secret = checkSecretRead(cmd, args, stdinFrom);
        if (secret) return secret;
        // `bash -n file` only parses the file; any other shell invocation runs it.
        const syntaxOnly = args.some((a) => /^-[a-zA-Z]*n[a-zA-Z]*$/.test(a));
        // S1: the pre-approved `bash -n` prints each line it cannot parse, so
        // it reads only files inside the checkout (`bash -n ~/.pypirc`, `bash -n <../x`).
        if (syntaxOnly) {
            const outside = checkOutsideRead(`${cmd} -n`, args, stdinFrom, moved || state.cwdMoved, left || state.cwdLeft);
            if (outside) return outside;
            // K1: `bash -n` is pre-approved as a parse-only check, so it writes no file either.
            const written = cmd === 'bash' ? checkApprovedFileWrite('bash -n', words.outs) : null;
            if (written) return written;
        }
        const target = args.find(isHostScript);
        if (!syntaxOnly && target !== undefined) return blockHostScript(`\`${cmd} ${target}\``);
        // No script operand: the shell reads its program from stdin
        // (`cat fetch-kernel.sh | bash`, `bash -s < fetch-kernel.sh`).
        if (!syntaxOnly && readsProgramFromStdin(args)) {
            const feeders = pipeFeeders(words);
            if (readsHostScriptOnStdin(words, feeders)) return blockHostScript(`\`${cmd}\` reading a host-modifying script on stdin`);
            for (const text of fedTexts(words, feeders)) {
                const r = checkCommand(text, nested());
                if (r) return r;
            }
        }
        return null;
    }
    // bash opens a redirection written on eval before eval runs its text, so
    // every command in the text inherits it: `eval git diff HEAD >.env` writes
    // .env as `git diff HEAD >.env` does. The text is checked with it.
    if (cmd === 'eval') {
        const outs = words.outs ?? [];
        const carried = stdinFrom !== undefined || outs.length ? { carriedRedirects: { outs, stdinFrom } } : {};
        return inThisShell(args.join(' '), carried);
    }
    // `trap 'exec <.env' DEBUG` runs its action as a command line later.
    if (cmd === 'trap') {
        const action = args.find((a) => !a.startsWith('-'));
        return action ? inThisShell(action) : null;
    }
    if (DNF.has(cmd)) return checkDnf(cmd, args);
    if (cmd === 'rpm') return checkRpm(args);
    if (cmd === 'rpm-ostree' || cmd === 'bootc' || cmd === 'pkcon') return checkImageTool(cmd, args);
    if (cmd === 'just') {
        return (
            checkJust(args, { ...(state.exportedEnv ?? {}), ...inlineEnv }) ??
            (APPROVED_JUST.has(args[0]) ? checkApprovedFileWrite(`just ${args[0]}`, words.outs) : null) ??
            (moved ? refuseMovedCwd('just') : null)
        );
    }
    if (cmd === 'systemd-run' || cmd === 'flatpak-spawn' || cmd === 'bwrap') {
        // They run a command outside this shell's folder and environment,
        // whatever options they are given (systemd-run starts it in the home
        // folder, flatpak-spawn --directory/--env, bwrap --chdir): look through
        // to it as a command run after leaving the checkout.
        const outside = () => nested(cmd === 'systemd-run' ? { cwdLeft: true } : { cwdMoved: true, cwdLeft: true });
        const at = args.findIndex((a) => isHostScript(a) || LOOKTHROUGH.has(basename(a)));
        if (at !== -1) {
            const r = checkSegment(carryInput(words, args.slice(at)), outside());
            if (r) return r;
        }
        const target = args.find(isHostScript);
        if (target !== undefined) return blockHostScript(`\`${cmd} ${target}\``);
        // That first word may be an option value (`bwrap --hostname find sudo
        // ...`), and the command may sit behind `env -S` or a wildcard name:
        // read every later word too, as behind an unlisted program.
        return checkUnlistedProgram(w, inlineEnv, outside, words);
    }
    if (CONTAINER_ENTER.has(cmd)) return checkContainerEnter(cmd, args, state, words);
    if (CONTAINER_ENGINES.has(cmd)) return checkContainerEngine(cmd, args);
    if (cmd === 'cosign') return checkCosign(args);
    if (cmd === 'skopeo') return checkSkopeo(args);
    // S1: each of these prints lines of the files it is given.
    const printsFiles = (filter = false) => checkSecretRead(cmd, args, stdinFrom, filter);
    // K1: and each is pre-approved as read-only, so none of them writes a file (#449).
    const batsEnv = { ...(state.exportedEnv ?? {}), ...inlineEnv };
    if (cmd === 'actionlint') return checkActionlint(args) ?? printsFiles() ?? checkApprovedFileWrite(cmd, words.outs);
    if (cmd === 'yq') return checkYq(args) ?? printsFiles(true) ?? checkApprovedFileWrite(cmd, words.outs);
    if (cmd === 'bats') {
        return (
            checkBatsEnv(batsEnv) ??
            checkBats(args) ??
            printsFiles() ??
            checkBatsOutside(args) ??
            checkApprovedFileWrite(cmd, words.outs) ??
            (moved ? refuseMovedCwd('bats') : null)
        );
    }
    if (cmd === 'npx') return checkNpx(args, moved, stdinFrom, batsEnv, words.outs);
    // S1: shellcheck quotes each line it reports on, so it reads only files inside the checkout.
    if (cmd === 'shellcheck') {
        return (
            printsFiles() ??
            checkOutsideRead(cmd, args, stdinFrom, moved || state.cwdMoved, left || state.cwdLeft) ??
            checkCheckSourced(args) ??
            checkApprovedFileWrite(cmd, words.outs) ??
            checkUnlistedProgram(w, inlineEnv, nested)
        );
    }
    if (SECRET_PRINTERS.has(cmd)) {
        return (
            printsFiles(cmd === 'jq') ??
            (cmd === 'jq' ? checkApprovedFileWrite(cmd, words.outs) : null) ??
            checkUnlistedProgram(w, inlineEnv, nested)
        );
    }
    return checkUnlistedProgram(w, inlineEnv, nested, STDIN_IS_DATA.has(cmd) ? undefined : words);
}

/** Analyse a command line. Returns null if allowed, else { blocked, reason }. */
export function checkCommand(command, state = {}) {
    // C1: a directory change anywhere in the command line counts for all of it.
    // Substitutions are checked before the segments around them (so
    // `cd sub && echo "$(just --evaluate)"` must already know about the cd), and
    // `( cd DIR && ... )` ends at the `)` but is not tracked as a scope: fail
    // closed rather than follow subshell nesting and execution order.
    const segments = tokenize(command);
    // T3: allexport anywhere in the text counts for all of it (and for any nested text, which inherits the state).
    if (!state.allexport && mentionsAllexport(command)) state.allexport = true;
    // Decided by the outermost text: a substitution shares the state and must not change it.
    state.ghRepoSure ??= exportsGhRepoFirst(command);
    // A redirection on the eval that runs this text applies to every command in it.
    if (state.carriedRedirects) for (const words of segments) attachRedirects(words, state.carriedRedirects);
    // The functions the line defines (also inside eval text, which runs in this
    // shell) and every segment a call of one may run, kept on the state so an
    // eval's text and a substitution see the ones around them.
    state.functions = new Set([...(state.functions ?? []), ...definedFunctions(command)]);
    state.knownSegments = [...(state.knownSegments ?? []), ...segments, ...evalTextSegments(segments)];
    const moves = [...segments, ...segments.flatMap(sourcedSegments)].filter(changesDirectory);
    // T3: kept on the state, so eval text (`trap '...' EXIT; eval 'NAME=x exit'`) sees a trap set around it.
    state.trapping = Boolean(state.trapping) || /\btrap\b/.test(command);
    // C2: a relative target is read from the checkout root only when nothing
    // has moved the shell before it: one change, in a line not already moved.
    const relativeOk = !state.cwdMoved && moves.length === 1;
    const cdpath = Boolean(process.env.CDPATH) || command.includes('CDPATH');
    // C2: with ln, mv or cp on the line a folder may have become a link out of
    // the checkout, so every directory change counts as leaving it. Kept on the
    // state so a substitution sees it: `ln -s /tmp t; x="$(cd t && git log -1)"`.
    state.linking = Boolean(state.linking) || mentionsLink(command, segments);
    if (moves.some((s) => state.linking || dirChangeLeaves(s, relativeOk, cdpath))) state.cwdLeft = true;
    if (moves.length) state.cwdMoved = true;
    // K1: a directory change into a folder that may be .git/hooks makes any relative write a hook write.
    if (moves.some((s) => s.some((x) => x.split('/').some((seg) => segmentMayBe(seg, 'hooks'))))) state.cwdInHooks = true;
    // K1: a directory change into certs/ makes every relative write target in the line one under certs/.
    if (moves.some((s) => s.some((x) => /(^|\/)certs(\/|$)/.test(x)))) state.cwdInCerts = true;
    // K1: `1<>file` opens the file for writing too, but the reader (a pinned shared copy) files it
    // as an input. Read the targets off the text; a `<>` inside quotes refuses more, never less.
    for (const m of command.matchAll(/<>\s*(?:"([^"]*)"|'([^']*)'|([^\s;&|()<>]+))/g)) {
        const r = checkWriteTarget(m[1] ?? m[2] ?? m[3], Boolean(state.cwdInCerts), movedKind(state, false));
        if (r) return r;
    }
    for (const name of arithmeticNames(command)) {
        const r = checkAssigned(name, `(( ${name} ))`);
        if (r) return r;
    }
    // T6, T7: integer variables, `[[ ]]` number tests, array element 0,
    // subscripts, values that hold an assigning expression, arrays filled from
    // an expansion and descriptor variables. The names are kept on the state too, so a
    // substitution sees them: `declare -i n; x="$(read n; git log -1)"`.
    state.integers = integerNames(segments, state.integers);
    state.namerefs = namerefNames(segments, state.namerefs);
    const assigned = assignedArithmeticRefusal(command, segments, state.integers);
    if (assigned) return assigned;
    // T3, T7, T8: `: ${NAME:=word}` assigns NAME with no NAME=value word.
    for (const name of defaultedNames(command)) {
        const r = checkAssigned(name, `\${${name}:=...}`);
        if (r) return r;
        if (assignmentIsExported(name, state)) (state.exportedEnv ??= {})[name] = null;
    }
    for (const sub of extractSubstitutions(command)) {
        const r = checkCommand(sub, state);
        if (r) return r;
    }
    spreadGroupRedirects(segments);
    markPipedGroups(command, segments);
    if (!state.rechecking) {
        for (const words of segments) {
            const r = checkFunctionCallRedirect(words, state);
            if (r) return r;
        }
    }
    for (const words of segments) {
        const r = checkSegment(words, state);
        if (r) return r;
    }
    return state.rechecking ? null : laterExportRefusal(command, segments, state);
}

/** Add the stdin file and output targets of `from` to the segment `words`. */
function attachRedirects(words, from) {
    if (from.stdinFrom !== undefined && words.stdinFrom === undefined) words.stdinFrom = from.stdinFrom;
    if (from.outs?.length) words.outs = [...(words.outs ?? []), ...from.outs];
}

// A shell function's name: `f() { ...; }` (also `f () ...`) and `function f ...`.
// A name starts only after a character that cannot be part of one, so a long
// word is tried once from its start, not from every character in it.
const FUNCTION_NAME_CHAR = String.raw`[^\s;&|()<>'"\x60$={}\\]`;
const FUNCTION_NAME = `${FUNCTION_NAME_CHAR}+`;
const POSIX_FUNCTION = new RegExp(`(?<!${FUNCTION_NAME_CHAR})(${FUNCTION_NAME})\\s*\\(\\s*\\)`, 'g');
const KEYWORD_FUNCTION = new RegExp(`(?<![\\w-])function\\s+(${FUNCTION_NAME})`, 'g');

/**
 * The names of the shell functions `command` defines. The raw text is read,
 * quotes included, so a function defined inside eval text
 * (`eval 'f() { git diff HEAD; }'`) counts too. A name found where no function
 * is defined only makes more calls checked, which can only refuse more.
 */
function definedFunctions(command) {
    const names = new Set();
    for (const m of command.matchAll(POSIX_FUNCTION)) names.add(m[1]);
    for (const m of command.matchAll(KEYWORD_FUNCTION)) names.add(m[1]);
    return names;
}

/** The command word of a segment, past assignments and shell keywords, or undefined. */
function commandWord(words) {
    for (let i = 0; i < words.length; i++) {
        const w = words[i];
        if (isAssignment(w) || KEYWORDS.has(w) || w === 'coproc') continue;
        // `time -p f >.env`: the keyword takes -p and --, and the call after it carries the redirection.
        if (w === 'time') {
            while (words[i + 1] === '-p' || words[i + 1] === '--') i++;
            continue;
        }
        return w;
    }
    return undefined;
}

// How deep evalTextSegments() reads an eval inside eval text.
const MAX_EVAL_DEPTH = 4;

/**
 * The segments of the text each eval in `segments` runs, and of any eval in
 * that text, and of the text given to `source /dev/stdin`. eval runs its text in this shell, so a function it defines
 * (`eval 'f() { git diff HEAD; }'; f >.env`) runs those commands when called.
 */
function evalTextSegments(segments, depth = 0) {
    const out = [];
    for (const words of segments) {
        spend();
        out.push(...sourcedSegments(words));
        const at = words.findIndex((w) => !isAssignment(w) && !KEYWORDS.has(w));
        if (at === -1 || words[at] !== 'eval') continue;
        const inner = tokenize(words.slice(at + 1).join(' '));
        out.push(...inner);
        if (depth + 1 < MAX_EVAL_DEPTH) out.push(...evalTextSegments(inner, depth + 1));
    }
    return out;
}

/**
 * A redirection written on the call of a shell function (`f >.env`, `f <.env`)
 * applies to every command the function's body runs, so `f() { git diff HEAD; };
 * f >.env` truncates .env as `git diff HEAD >.env` does, and a body may call a
 * function defined after it. Where each body starts and ends is not tracked:
 * every segment the line holds (and those of the lines around it and of eval
 * text) is checked again as though the call's redirection were written on it,
 * which reads more commands than the shell would and can only refuse more. A
 * descriptor form (`2>&1`) and /dev/null name no file and pass as they do on
 * the plain command. The checks made this way do not look for calls again.
 */
function checkFunctionCallRedirect(call, state) {
    const name = commandWord(call);
    if (name === undefined || !state.functions?.has(name)) return null;
    if (call.stdinFrom === undefined && !(call.outs ?? []).length) return null;
    for (const body of state.knownSegments ?? []) {
        spend();
        const copy = Object.assign(body.slice(), {
            stdinFrom: body.stdinFrom,
            hereString: body.hereString,
            heredocBody: body.heredocBody,
            pipedFrom: body.pipedFrom,
            outs: body.outs ?? [],
        });
        attachRedirects(copy, call);
        const r = checkSegment(copy, Object.assign(Object.create(state), { rechecking: true }));
        if (r) {
            return {
                ...r,
                reason:
                    `\`${name}\` is a shell function called with a redirection, and bash applies it to every command ` +
                    `the function runs, so each is checked as though the redirection were written on it. ${r.reason}`,
            };
        }
    }
    return null;
}

// Words that only close a group: `{ ...; }`, `if ...; fi`, `for ...; done`, `case ...; esac`.
// The `)` of a subshell already ends its segment and leaves no word.
const GROUP_CLOSERS = new Set(['}', 'fi', 'done', 'esac']);

/**
 * A redirection written after a group closer (`{ git log --stdin; } <.env`,
 * `( git diff HEAD ) >.env`, `done >.env`, `coproc { ...; } <.env`) applies to
 * every command in the group, but the reader hangs it on the closer's own
 * segment. Give it to every earlier segment in the line as well: where the
 * group began is not tracked, and reading more commands than the shell would
 * can only refuse more.
 */
function spreadGroupRedirects(segments) {
    segments.forEach((closer, at) => {
        if (!closer.every((w) => GROUP_CLOSERS.has(w))) return;
        const outs = closer.outs ?? [];
        if (closer.stdinFrom === undefined && !outs.length) return;
        for (const inner of segments.slice(0, at)) {
            if (closer.stdinFrom !== undefined && inner.stdinFrom === undefined) inner.stdinFrom = closer.stdinFrom;
            if (outs.length) inner.outs = [...(inner.outs ?? []), ...outs];
        }
    });
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

const ROOT = fileURLToPath(new URL('../..', import.meta.url));

/**
 * Claude Code keeps the shell's directory between Bash calls and reports it as
 * `cwd`, so an earlier call's `cd` counts as one in this command line.
 * K1: a session already inside certs/ writes there with a relative target and
 * no cd in the command line. C1: a session in any other directory than the
 * checkout root runs that directory's justfile or tests. C2: a session outside
 * the checkout runs git outside it. The cwd is measured from the checkout root,
 * both read as real paths (a `/home` -> `/var/home` link still matches), so a
 * checkout that itself sits under some outer certs/ directory is unaffected.
 */
export function startState(cwd, root = ROOT) {
    if (typeof cwd !== 'string' || cwd === '') return {};
    const real = (p) => {
        try {
            return realpathSync(p);
        } catch {
            return p;
        }
    };
    const rel = relative(real(root), real(resolve(root, cwd)));
    if (rel === '..' || rel.startsWith('../') || rel.startsWith('/')) return { cwdMoved: true, cwdLeft: true };
    if (rel === '') return {};
    return /(^|\/)certs(\/|$)/.test(rel) ? { cwdMoved: true, cwdInCerts: true } : { cwdMoved: true };
}

export function main(check = checkCommand, budgetMs = BUDGET_MS) {
    // Claude Code blocks only on exit 2; any other failure (an uncaught
    // exception exits 1) lets the command run. So nothing may escape this function.
    try {
        let payload;
        try {
            payload = JSON.parse(readFileSync(0, 'utf8'));
        } catch {
            process.stderr.write('guard-bash: could not parse hook input as JSON; blocking (fail closed).\n');
            process.exit(2);
        }
        if (payload?.tool_name && payload.tool_name !== 'Bash') process.exit(0);
        const command = payload?.tool_input?.command;
        if (typeof command !== 'string' || !command.trim()) process.exit(0);

        startBudget(budgetMs);
        const result = check(command, startState(payload?.cwd));
        if (result) {
            process.stderr.write(`guard-bash: ${result.reason}\n`);
            process.exit(2);
        }
    } catch (err) {
        if (err instanceof OverBudget) {
            process.stderr.write(`guard-bash: ${err.message}\n${GUIDANCE}\n`);
            process.exit(2);
        }
        process.stderr.write(`guard-bash: internal error (${err?.message ?? err}); blocking (fail closed).\n`);
        process.exit(2);
    }
    process.exit(0);
}

/** True when this file is the program being run (also through a symlink); never fails open. */
function isMain() {
    const arg = process.argv[1];
    if (!arg) return false;
    const self = fileURLToPath(import.meta.url);
    if (resolve(arg) === self) return true;
    try {
        return realpathSync(arg) === self;
    } catch {
        // Cannot tell: assume we are the hook if the file is named like it.
        return basename(arg) === 'guard-bash.mjs';
    }
}

if (isMain()) main();
