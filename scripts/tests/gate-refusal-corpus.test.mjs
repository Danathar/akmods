// Runs the fleet's shared refusal corpus against this repository's Bash gate.
//
// Each repository in the fleet keeps its own PreToolUse gate, and the copies
// are separate code: a bypass fixed in one says nothing about the others.
// tests/fixtures/gate-refusal-corpus.json is the one table they share. Each
// row is a command, the verdict every gate has to reach, and the command
// prefixes the row depends on; a row runs here only when this repository's
// allow list covers every one of those prefixes. The canonical copy lives in
// Danathar/atomic-image-builder (docs/gate-refusal-corpus.md), so the file is
// pinned by hash and never edited here.
// A row with `cwd: "outside"` also runs the hook from that directory, not just
// with the directory in its payload.
//
// KNOWN_GAPS lists the rows this gate does not refuse yet. Each one is
// asserted to still get through, so fixing a gap fails this test until its id
// is removed, and a row that is not listed can never regress silently.
//
// The same rows are joined to docs/security/SECURITY-AI.md, where a reader
// learns what the gate refuses: a class refused here that section 7 of the page
// never mentions fails too, so a corpus sync or a closed gap cannot leave the
// page describing the gate as it was before (#364).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BUDGET_MS, checkCommand } from '../../.claude/hooks/guard-bash.mjs';
import { startBudget } from '../../.claude/hooks/shell-reader.mjs';
const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const CORPUS_PATH = `${ROOT}tests/fixtures/gate-refusal-corpus.json`;
const CORPUS_SHA256 = '7d1c8166e410822f033a42510f575868e54c67262b13ec2acb40d2323982ceab';
const settings = JSON.parse(readFileSync(`${ROOT}.claude/settings.json`, 'utf8'));
const raw = readFileSync(CORPUS_PATH);
const corpus = JSON.parse(raw.toString('utf8'));

// Allow rows this gate refuses on purpose. The corpus says the command may be
// allowed; this gate is stricter and refuses it anyway, and the owner decided
// to keep it that way. Each id is asserted to still be refused, so the list
// cannot go stale.
//
//   allow-quoted-substitution-array  `x=("$(git log -1)")`: the reader splits
//       the array at its parentheses and leaves the quoted substitution alone
//       where a command name would stand. A command name that holds `$` could
//       be `cd`, so it counts as a directory change and git is refused after
//       it. Telling an array element from a command name would loosen that.
//   dir-change-cdpath-allow-root  `CDPATH=/tmp; cd "$CLAUDE_PROJECT_DIR"`: git
//       runs after a cd only when its target is one literal directory inside
//       the checkout, and on a line that sets CDPATH a relative one must start
//       with `./` too. A variable is not a literal path, so the cd counts as
//       leaving the checkout, with or without CDPATH. Reading the variable's
//       value would loosen that.
//   allow-function-call-redirect-no-gated-command,
//   allow-function-call-compound-body-no-gated-command
//       `f() { echo hi; }; f >out; git diff HEAD`: a pre-approved git command
//       may write no file (#443), and the gate does not track where a function
//       body ends, so every command on the line is checked as though the call's
//       `>out` were written on it, `git diff HEAD` included. Telling which
//       commands a body runs would loosen that: a body can call a function
//       defined later, or call itself, and run a git written after the call.
const OVER_REFUSED = new Set([
    'allow-quoted-substitution-array', 'dir-change-cdpath-allow-root',
    'allow-function-call-redirect-no-gated-command', 'allow-function-call-compound-body-no-gated-command',
]);

const KNOWN_GAPS = new Set([
    // A brace group that builds an output option: the gate reads a read of a
    // secret file, not a write through git.
    'brace-expansion-flag',
]);

// The command prefix each wildcard Bash(...) allow rule covers. The fleet
// spells a prefix rule three ways (`git diff:*`, `git diff *`, `git diff*`);
// a rule with no wildcard allows one exact command and covers no prefix.
function allowPrefixes(config) {
    const prefixes = [];
    for (const rule of config.permissions?.allow ?? []) {
        if (!rule.startsWith('Bash(') || !rule.endsWith(')')) continue;
        const body = rule.slice('Bash('.length, -1);
        const suffix = [':*', ' *', '*'].find((s) => body.endsWith(s));
        if (suffix) prefixes.push(body.slice(0, -suffix.length));
    }
    return prefixes;
}

const covered = (prefix, prefixes) =>
    prefixes.some((rule) => prefix === rule || prefix.startsWith(`${rule} `));

const PREFIXES = allowPrefixes(settings);
const applies = (row) => row.requires.every((prefix) => covered(prefix, PREFIXES));

function hookCommand() {
    const entry = (settings.hooks?.PreToolUse ?? []).find((e) => e.matcher === 'Bash');
    assert.ok(entry, '.claude/settings.json registers no PreToolUse hook for Bash');
    return entry.hooks[0].command;
}

// Most rows ask checkCommand(), the whole decision, in this process: starting
// bash and node once per row took most of this file's time, and the mutation
// check runs the file once per mutant. An error fails the row; the program
// would turn it into a refusal. The hook reads both of these, and Claude Code
// starts it in the checkout root.
process.env.CLAUDE_PROJECT_DIR = ROOT.replace(/\/$/, '');
process.chdir(ROOT);

function decide(command) {
    startBudget(BUDGET_MS);
    try {
        return checkCommand(command) ? 'refuse' : 'allow';
    } finally {
        startBudget(Infinity);
    }
}

// Run the hook the way Claude Code does: the registered command, the tool
// call as JSON on stdin. Exit 2, or a "deny" decision on stdout, refuses.
function decideAsProgram(command, cwd = ROOT) {
    const result = spawnSync('bash', ['-c', hookCommand()], {
        input: JSON.stringify({
            tool_name: 'Bash',
            tool_input: { command },
            cwd,
        }),
        cwd,
        env: { ...process.env, CLAUDE_PROJECT_DIR: ROOT.replace(/\/$/, '') },
        encoding: 'utf8',
    });
    return result.status === 2 || result.stdout.includes('"deny"') ? 'refuse' : 'allow';
}

const rowsById = new Map(corpus.rows.map((row) => [row.id, row]));

test('the corpus is the canonical copy', () => {
    assert.equal(createHash('sha256').update(raw).digest('hex'), CORPUS_SHA256,
        'tests/fixtures/gate-refusal-corpus.json differs from the pinned copy; change it in atomic-image-builder and copy it again');
    assert.equal(corpus.schema, 1);
});

test('each fleet spelling of a prefix rule covers the prefix, at a word boundary', () => {
    for (const rule of ['Bash(git diff:*)', 'Bash(git diff *)', 'Bash(git diff*)']) {
        assert.ok(covered('git diff', allowPrefixes({ permissions: { allow: [rule] } })), rule);
    }
    assert.ok(!covered('git diff', allowPrefixes({ permissions: { allow: ['Bash(git diff)'] } })));
    assert.ok(!covered('git diffx', allowPrefixes({ permissions: { allow: ['Bash(git diff:*)'] } })));
});

test('git branch is allowed only in the exact forms that list branches', () => {
    // A wildcard rule also allows `git branch -D`, `-f` and `-M`, which delete
    // or rewind a local branch with no prompt, and the gate does not read
    // `git branch`. Exact rules cover no prefix, so the corpus `local ref`
    // rows do not run here.
    assert.ok(!covered('git branch', PREFIXES),
        'a wildcard rule covers git branch; allow only its exact read forms');
    assert.deepEqual(
        settings.permissions.allow.filter((rule) => rule.startsWith('Bash(git branch')),
        ['Bash(git branch)', 'Bash(git branch -a)', 'Bash(git branch -r)', 'Bash(git branch -v)',
            'Bash(git branch -vv)', 'Bash(git branch --list)', 'Bash(git branch --show-current)']);
});

test('every over-refused row is an allow row that runs here', () => {
    for (const id of OVER_REFUSED) {
        const row = rowsById.get(id);
        assert.ok(row, `OVER_REFUSED names ${id}, which is not in the corpus`);
        assert.equal(row.verdict, 'allow', `${id} is not an allow row`);
        assert.ok(applies(row), `${id} does not run here; remove it from OVER_REFUSED`);
    }
});

test('every known gap names a reachable refuse row', () => {
    for (const id of KNOWN_GAPS) {
        const row = rowsById.get(id);
        assert.ok(row, `KNOWN_GAPS names ${id}, which is not in the corpus`);
        assert.equal(row.verdict, 'refuse', `${id} is not a refuse row`);
        assert.ok(applies(row), `${id} does not run here; remove it from KNOWN_GAPS`);
    }
});

test('the registered hook command decides as checkCommand() does', () => {
    for (const verdict of ['allow', 'refuse']) {
        const row = corpus.rows.find((r) => r.verdict === verdict && !('cwd' in r) && applies(r)
            && !OVER_REFUSED.has(r.id) && !KNOWN_GAPS.has(r.id));
        assert.equal(decideAsProgram(row.command), verdict, row.id);
        assert.equal(decide(row.command), verdict, row.id);
    }
});

for (const row of corpus.rows.filter(applies)) {
    test(`${row.verdict} ${row.id}: ${row.command}`, () => {
        assert.ok(row.cwd === undefined || row.cwd === 'outside',
            `${row.id} has unsupported cwd: ${JSON.stringify(row.cwd)}`);
        const outside = row.cwd === 'outside'
            ? mkdtempSync(join(tmpdir(), 'akmods-gate-refusal-cwd-'))
            : undefined;
        const cwd = outside ?? ROOT;
        try {
            // Only the program reads the session's directory from the payload.
            const got = outside ? decideAsProgram(row.command, cwd) : decide(row.command);
            if (OVER_REFUSED.has(row.id)) {
                assert.equal(got, 'refuse',
                    `the gate now allows ${row.id}; remove it from OVER_REFUSED`);
            } else if (KNOWN_GAPS.has(row.id)) {
                assert.equal(got, 'allow',
                    `the gate now refuses ${row.id}; remove it from KNOWN_GAPS`);
            } else {
                assert.equal(got, row.verdict, `${row.id}: ${row.why}`);
            }
        } finally {
            if (outside) rmSync(outside, { recursive: true, force: true });
        }
    });
}

const PAGE = 'docs/security/SECURITY-AI.md';
const SECTION = '## 7. What the Bash guard refuses';

// Per refusal class, the words section 7 of the page must carry. Every word
// listed must appear (any case, line wraps ignored). A keyword is not proof the
// page explains the class well; it only stops the page going silent about it.
const CLASS_KEYWORDS = {
    'comment': ['comment', 'apostrophe'],
    'compound command': ['compound'],
    'configuration override': ['safe.bareRepository', '--config-env'],
    'configuration reach': ['XDG_CONFIG_HOME', 'printf -v', 'mapfile', 'arithmetic', 'getopts'],
    'configuration removal': ['unset', 'export -n', '+x', 'env -u', 'env -i', '--ignore-environment', 'exec -c',
        'GIT_CONFIG'],
    'directory change': ['pushd', 'env -C'],
    'environment': ['GIT_EXTERNAL_DIFF'],
    'here-document': ['here-document', "<<'EOF'"],
    'name spelling': ['brace group', 'extglob'],
    'named repository': ['--git-dir'],
    'option that reads a file': ['--shallow-file'],
    'plain-file read': ['--no-index', 'plain file'],
    'redirection': ['redirection', 'stdin'],
    'shell expansion': ['substitution inside double quotes', "$'...'"],
    'shell standard input': ["printf's format string", 'here-string', 'here-document'],
    'test runner file option': ['--setup-suite-file', '--gather-test-outputs-in'],
    'unlisted program': ['setarch'],
    'wrapper': ['wrapper'],
    'write through git': ['--output='],
};

// The classes with at least one refuse row that runs here and is not a known gap.
function refusedClasses(rows, runs = applies, gaps = KNOWN_GAPS) {
    const refused = rows.filter((row) => row.verdict === 'refuse' && runs(row) && !gaps.has(row.id));
    return [...new Set(refused.map((row) => row.class))].sort();
}

// Section 7 without its heading, up to the next `##`; empty when it is missing.
function refusalSection(page) {
    const lines = page.split(/\r?\n/);
    const start = lines.indexOf(SECTION);
    if (start === -1) return '';
    const rest = lines.slice(start + 1);
    const end = rest.findIndex((line) => /^#{1,2} /.test(line));
    return rest.slice(0, end === -1 ? rest.length : end).join('\n');
}

// One message per class that section 7 does not mention, naming the class. A
// class with no keywords declared is reported too.
function undocumented(classes, page, keywords) {
    const flowed = refusalSection(page).replace(/\s+/g, ' ').toLowerCase();
    return classes.flatMap((name) => {
        if (!Object.hasOwn(keywords, name)) return [`${name}: no keywords declared in CLASS_KEYWORDS`];
        const missing = keywords[name].filter((word) => !flowed.includes(word.toLowerCase()));
        return missing.length ? [`${name}: "${SECTION}" in ${PAGE} does not mention ${missing.join(', ')}`] : [];
    });
}

test('the safety page mentions every class of command the gate refuses here', () => {
    const page = readFileSync(`${ROOT}${PAGE}`, 'utf8');
    assert.deepEqual(undocumented(refusedClasses(corpus.rows), page, CLASS_KEYWORDS), []);
});

test('the page keywords cover exactly the classes the gate refuses here', () => {
    assert.deepEqual(Object.keys(CLASS_KEYWORDS).sort(), refusedClasses(corpus.rows));
});

test('only a refuse row that runs here and is not a known gap needs a mention', () => {
    const rows = [
        { id: 'a', class: 'wrapper', verdict: 'refuse' },
        { id: 'b', class: 'wrapper', verdict: 'refuse' },
        { id: 'c', class: 'ordinary use', verdict: 'allow' },
        { id: 'd', class: 'redirection', verdict: 'refuse' },
        { id: 'e', class: 'push', verdict: 'refuse', elsewhere: true },
    ];
    assert.deepEqual(refusedClasses(rows, (row) => !row.elsewhere, new Set(['b', 'd'])), ['wrapper']);
});

test('the page check names a class or keyword that section 7 lacks', () => {
    const keywords = { 'configuration removal': ['env -i', 'exec -c'], 'wrapper': ['wrapper'] };
    const classes = Object.keys(keywords);
    const check = (body, after = '') => undocumented(classes, `${SECTION}\n\n${body}\n## Next\n${after}\n`, keywords);
    assert.deepEqual(check('A Wrapper. So are env\n-i and\n### Deeper\nexec -c.'), []);

    const silent = check('env -i and exec -c only.', 'A wrapper, outside the section.');
    assert.equal(silent.length, 1);
    assert.match(silent[0], /^wrapper: /);

    const partial = check('A wrapper. Also env -i.');
    assert.equal(partial.length, 1);
    assert.match(partial[0], /^configuration removal: .* does not mention exec -c$/);

    assert.deepEqual(undocumented(['push'], `${SECTION}\npush\n`, keywords),
        ['push: no keywords declared in CLASS_KEYWORDS']);
    assert.equal(undocumented(classes, 'A wrapper, env -i and exec -c.', keywords).length, 2);
});
