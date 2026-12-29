// The refusal corpus is a byte copy of a file kept in another repository. Its
// test pins the copy's hash, which cannot notice a copy that has fallen behind,
// so .github/workflows/nightly-compliance.yml compares it with the original.
// These tests run that step's script against
// a stub `gh`. The corpus may also match any version its repository committed in
// the last 7 days, because a change there reaches this copy as a sync pull
// request some time later (Danathar/atomic-image-builder#966).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const path = fileURLToPath(new URL('../../.github/workflows/nightly-compliance.yml', import.meta.url));
const workflow = readFileSync(path, 'utf8');
const block =
    /^ {6}- name: Compare the shared refusal corpus with atomic-image-builder\n(?: {8}.*\n)*? {8}run: \|\n((?:(?: {10}.*)?\n)+)/m.exec(
        workflow,
    );
assert.ok(block, 'nightly-compliance.yml has no step comparing the shared refusal corpus');
const script = block[1].replace(/^ {10}/gm, '');

const CORPUS = 'tests/fixtures/gate-refusal-corpus.json';
const ORIGINALS = { [CORPUS]: 'Danathar/atomic-image-builder' };

// Serves the two `gh api` calls the step makes from $REMOTE: a file (at `main`,
// or at the commit in `?ref=`) and the commits that touched a path since a date.
const STUB = `#!/usr/bin/env node
const { readFileSync } = require('node:fs');
const remote = JSON.parse(readFileSync(process.env.REMOTE, 'utf8'));
const [api, target, flag, value, ...rest] = process.argv.slice(2);
const url = new URL(target, 'https://api.github.com/');
const [, repo, kind, file] = /^\\/repos\\/([^/]+\\/[^/]+)\\/(contents|commits)\\/?(.*)$/.exec(url.pathname) ?? [];
const fail = (why) => {
    console.error(why);
    process.exit(2);
};
if (api !== 'api' || rest.length > 0) fail('unexpected gh call: ' + process.argv.slice(2).join(' '));
if (kind === 'contents' && flag === '-H' && value === 'Accept: application/vnd.github.raw') {
    const ref = url.searchParams.get('ref') ?? 'main';
    const text = remote.files[[repo, file, ref].join(' ')];
    if (text === undefined) fail('HTTP 404');
    process.stdout.write(text);
} else if (kind === 'commits' && flag === '--jq' && value === '.[].sha') {
    if (remote.noHistory) fail('HTTP 502');
    const since = Date.parse(url.searchParams.get('since'));
    if (Number.isNaN(since)) fail('no since date');
    for (const c of remote.commits) {
        if (c.repo === repo && c.file === url.searchParams.get('path') && Date.parse(c.date) >= since) console.log(c.sha);
    }
} else fail('unexpected gh call: ' + process.argv.slice(2).join(' '));
`;

// Runs the step where each file in `behind` differs from its original and each
// file in `unreachable` cannot be fetched. `copyAge` commits the version held
// here to the original's history that many days ago; `noHistory` makes the
// commit list fail.
function compare({ behind = [], unreachable = [], copyAge, noHistory = false } = {}) {
    const dir = mkdtempSync(join(tmpdir(), 'nightly-guard-files-'));
    try {
        const write = (name, text, mode) => {
            mkdirSync(dirname(join(dir, name)), { recursive: true });
            writeFileSync(join(dir, name), text, { mode });
        };
        write('bin/gh', STUB, 0o755);
        const remote = { files: {}, commits: [], noHistory };
        const commit = (repo, file, sha, days, text) => {
            remote.files[[repo, file, sha].join(' ')] = text;
            remote.commits.push({ repo, file, sha, date: new Date(Date.now() - days * 86_400_000).toISOString() });
        };
        for (const [file, repo] of Object.entries(ORIGINALS)) {
            write(`checkout/${file}`, `copy of ${file}\n`);
            if (unreachable.includes(file)) continue;
            const now = `${behind.includes(file) ? 'newer' : 'copy of'} ${file}\n`;
            remote.files[[repo, file, 'main'].join(' ')] = now;
            commit(repo, file, 'c0ffee1', 0.1, now);
            if (copyAge !== undefined) commit(repo, file, 'c0ffee2', copyAge, `copy of ${file}\n`);
        }
        write('remote.json', JSON.stringify(remote));
        return spawnSync('bash', ['-e', '-c', script], {
            cwd: join(dir, 'checkout'),
            encoding: 'utf8',
            env: { CORPUS, PATH: `${join(dir, 'bin')}:${process.env.PATH}`, REMOTE: join(dir, 'remote.json') },
        });
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

const errors = (run) => run.stdout.split('\n').filter((l) => l.startsWith('::error::'));

test('copies that match their originals pass', () => {
    const run = compare();
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.deepEqual(errors(run), []);
    for (const [file, repo] of Object.entries(ORIGINALS)) {
        assert.ok(run.stdout.includes(`${file} matches ${repo} main (`), run.stdout);
    }
});

for (const [file, repo] of Object.entries(ORIGINALS)) {
    test(`a ${file} that is behind its original fails the step`, () => {
        const run = compare({ behind: [file] });
        assert.equal(run.status, 1, run.stdout + run.stderr);
        assert.equal(errors(run).length, 1, run.stdout);
        assert.ok(errors(run)[0].startsWith(`::error::${file} is `), run.stdout);
        assert.ok(errors(run)[0].includes(`; ${repo} main has `), run.stdout);
    });
}

for (const file of Object.keys(ORIGINALS)) {
    test(`an original of ${file} that cannot be fetched fails the step`, () => {
        const run = compare({ unreachable: [file] });
        assert.notEqual(run.status, 0, run.stdout);
        assert.ok(!run.stdout.includes(`${file} matches `), run.stdout);
    });
}

test('a corpus copy equal to a 3-day-old version passes', () => {
    const run = compare({ behind: [CORPUS], copyAge: 3 });
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.deepEqual(errors(run), []);
    assert.ok(run.stdout.includes(`${CORPUS} matches a version ${ORIGINALS[CORPUS]} committed in the last 7 days`), run.stdout);
});

test('a corpus copy equal to a 10-day-old version fails', () => {
    const run = compare({ behind: [CORPUS], copyAge: 10 });
    assert.equal(run.status, 1, run.stdout + run.stderr);
    assert.equal(errors(run).length, 1, run.stdout);
});

test('a corpus copy behind its original fails when the commit list cannot be read', () => {
    const run = compare({ behind: [CORPUS], copyAge: 3, noHistory: true });
    assert.equal(run.status, 1, run.stdout + run.stderr);
    assert.equal(errors(run).length, 1, run.stdout);
    assert.match(run.stdout, /^::warning::could not list the recent versions of /m);
});

// The badge shows the last run on main, so a sync has to start one. Every file
// the workflow compares with another repository's copy must be in the list.
test('a merge that syncs a compared file runs the nightly again', () => {
    const push = /^on:\n(?:(?: .*)?\n)*? {2}push:\n {4}branches: \[main\]\n {4}paths:\n((?: {6}- .*\n)+)/m.exec(workflow);
    assert.ok(push, 'nightly-compliance.yml has no push trigger limited to main and to paths');
    const listed = push[1].trim().split('\n').map((line) => line.trim().slice(2));
    const compared = new Set([
        ...[...workflow.matchAll(/^ +compare (\S+) Danathar\//gm)].map((match) => match[1]),
        ...[...workflow.matchAll(/^ +CORPUS: (\S+)$/gm)].map((match) => match[1]),
    ]);
    assert.deepEqual([...listed].sort(), [...compared].sort());
});
