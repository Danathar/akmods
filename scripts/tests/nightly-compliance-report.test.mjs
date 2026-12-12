// The `report` job of nightly-compliance.yml is what turns a red night into an
// issue. A job stopped by its own `timeout-minutes` ends `cancelled`, and the
// job once skipped every run with a cancelled check, so a check that hung every
// night opened nothing (#367). These tests evaluate the job's real `if:` and
// run its real step against a stub `gh`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..', '..');
const workflow = fs.readFileSync(path.join(repoRoot, '.github/workflows/nightly-compliance.yml'), 'utf8');

// The lines of the `report` job, which is the last job of the file or ends at
// the next two-space key.
function reportJob() {
    const lines = workflow.split('\n');
    const start = lines.indexOf('  report:');
    assert.notEqual(start, -1, 'nightly-compliance.yml has no report job');
    const rest = lines.slice(start + 1);
    const end = rest.findIndex((l) => /^ {0,2}[\w-]+:/.test(l));
    return rest.slice(0, end === -1 ? rest.length : end);
}

function condition() {
    const found = reportJob().map((l) => /^ {4}if: \$\{\{ (.+) \}\}$/.exec(l)?.[1]).filter(Boolean);
    assert.equal(found.length, 1, 'the report job no longer has exactly one `if: ${{ ... }}`');
    return found[0];
}

// Evaluates the condition for the operators it uses. Any other context or
// function it starts to read throws, so a rewrite cannot pass unevaluated.
function reports({ event, ref = 'refs/heads/main', results }) {
    const text = condition();
    // Without a status function GitHub adds `success() &&`.
    assert.match(text, /\balways\(\)/);
    const evaluate = new Function('github', 'results', 'always', 'contains', `return (${text.replaceAll('needs.*.result', 'results')});`);
    return evaluate({ event_name: event, ref }, results, () => true, (list, item) => list.includes(item));
}

const green = ['success', 'success', 'success', 'success', 'success', 'success'];
const withOne = (result) => [...green.slice(1), result];

test('a scheduled run with a cancelled check is reported', () => {
    assert.equal(reports({ event: 'schedule', results: withOne('cancelled') }), true);
    assert.equal(reports({ event: 'schedule', results: green.map(() => 'cancelled') }), true);
    assert.equal(reports({ event: 'schedule', results: ['failure', ...withOne('cancelled').slice(1)] }), true);
});

test('the report job still runs for the other scheduled and manual results on main', () => {
    for (const event of ['schedule', 'workflow_dispatch']) {
        assert.equal(reports({ event, results: green }), true, event);
        assert.equal(reports({ event, results: withOne('failure') }), true, event);
    }
});

test('a cancelled manual run and any run off main are not reported', () => {
    assert.equal(reports({ event: 'workflow_dispatch', results: withOne('cancelled') }), false);
    for (const event of ['schedule', 'workflow_dispatch']) {
        assert.equal(reports({ event, ref: 'refs/heads/topic', results: withOne('failure') }), false, event);
    }
});

// The body of the report job's `run: |` block.
function reportScript() {
    const lines = reportJob();
    const start = lines.indexOf('        run: |');
    assert.notEqual(start, -1, 'the report job has no `run: |` step');
    const rest = lines.slice(start + 1);
    const end = rest.findIndex((l) => l.trim() !== '' && !l.startsWith(' '.repeat(10)));
    return rest.slice(0, end === -1 ? rest.length : end).map((l) => l.slice(10)).join('\n');
}

// Runs the step with issue 42 as the open tracking issue and returns every
// `gh` call, one array of arguments each.
function runReport(results) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nightly-report-'));
    try {
        const log = path.join(dir, 'calls');
        fs.writeFileSync(
            path.join(dir, 'gh'),
            '#!/usr/bin/env bash\nprintf \'%s\\0\' "$@" >> "$GH_LOG"\nprintf \'\\n\\0\' >> "$GH_LOG"\n[ "$1 $2" = "issue list" ] && echo 42\nexit 0\n',
            { mode: 0o755 },
        );
        const run = spawnSync('bash', ['-c', reportScript()], {
            encoding: 'utf8',
            env: {
                PATH: `${dir}:${process.env.PATH}`,
                GH_LOG: log,
                GH_REPO: 'Danathar/akmods',
                TITLE: 'Nightly compliance failing',
                GITHUB_SERVER_URL: 'https://github.com',
                GITHUB_REPOSITORY: 'Danathar/akmods',
                GITHUB_RUN_ID: '1',
                GITHUB_STEP_SUMMARY: path.join(dir, 'summary'),
                ...results,
            },
        });
        assert.equal(run.status, 0, run.stderr);
        return fs.readFileSync(log, 'utf8').split('\0\n\0').filter(Boolean).map((call) => call.split('\0'));
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

test('a cancelled check is written into the open issue and does not close it', () => {
    const calls = runReport({
        UNIT: 'success', NODE: 'success', SHELLCHECK: 'success', ACTIONLINT: 'success', POLICIES: 'success', E2E: 'cancelled',
    });
    assert.deepEqual(calls.map((c) => c.slice(0, 2).join(' ')), ['issue list', 'issue comment']);
    assert.match(calls[1][calls[1].indexOf('--body') + 1], /e2e \(cancelled\)/);
});

// The shared refusal corpus is a copy of the canonical file in
// Danathar/atomic-image-builder. The corpus test pins the copy's hash, which
// catches a local edit but not a copy that has fallen behind its original, so
// the nightly run compares it with that repository's main (#393).
test('the policies job compares the shared refusal corpus with atomic-image-builder', () => {
    const lines = workflow.split('\n');
    const at = lines.findIndex((l) => l === '      - name: Compare the shared refusal corpus with atomic-image-builder');
    assert.notEqual(at, -1, 'nightly-compliance.yml no longer compares the shared refusal corpus');
    const next = lines.findIndex((l, i) => i > at && /^ {6}- name:|^ {2}[\w-]+:/.test(l));
    const step = lines.slice(at, next === -1 ? lines.length : next).join('\n');
    assert.match(step, /CORPUS: tests\/fixtures\/gate-refusal-corpus\.json/);
    assert.match(step, /repos\/Danathar\/atomic-image-builder\/contents\/\$CORPUS/);
    assert.match(step, /sha256sum "\$CORPUS"/);
    assert.match(step, /exit 1/);
    // It must live in the job that has the repository checked out.
    const job = [...lines.slice(0, at)].reverse().find((l) => /^ {2}[\w-]+:/.test(l));
    assert.equal(job, '  policies:');
});
