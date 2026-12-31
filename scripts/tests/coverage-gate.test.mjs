import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseRegistry, parseBats, evaluate, renderTable, parseLcov, evaluateLcov } from '../coverage-gate.mjs';

const registryMd = `
### P1 — org
### P3 — README
### T2 — *(retired 2026-07-30)* ZFS akmod
### T3 — Hardened discovery
Not a heading: ### T9 inline
`;

const cfg = {
    patches: { floor: { percent: 100 }, exempt: { P3: 'prose' }, extraTags: ['GEN'] },
    bats: { floor: { tests: 2 } },
};

test('parseRegistry reads P/T headings and flags retired ones', () => {
    assert.deepEqual(parseRegistry(registryMd), [
        { id: 'P1', retired: false },
        { id: 'P3', retired: false },
        { id: 'T2', retired: true },
        { id: 'T3', retired: false },
    ]);
});

test('parseBats attributes covers tags only to the @test directly below', () => {
    const r = parseBats(['# covers: P1, T3', '@test "a" {', '}', '# covers: P3', '', 'helper() {', '}', '@test "b" {', '}'].join('\n'));
    assert.equal(r.tests, 2);
    assert.deepEqual([...r.tags].sort(), ['P1', 'T3']);
});

test('passes when every required patch is tagged and the test floor is met', () => {
    const r = evaluate(cfg, parseRegistry(registryMd), new Set(['P1', 'T3', 'GEN']), 2);
    assert.deepEqual(r.failures, []);
    assert.match(renderTable(r.rows), /\| fork patches with a bats test \| 100\.00% \(2\/2\) \| 100% \| ok \|/);
});

test('retired and exempt patches are not required', () => {
    const r = evaluate(cfg, parseRegistry(registryMd), new Set(['P1', 'T3']), 2);
    assert.deepEqual(r.failures, []);
});

test('an untested patch fails and is named', () => {
    const r = evaluate(cfg, parseRegistry(registryMd), new Set(['P1']), 2);
    assert.equal(r.failures.length, 1);
    assert.match(r.failures[0], /50\.00% is below the 100% floor; untested: T3/);
    assert.match(renderTable(r.rows), /BELOW FLOOR/);
});

test('a tag naming no known patch fails (typos, patches removed from the registry)', () => {
    const r = evaluate(cfg, parseRegistry(registryMd), new Set(['P1', 'T3', 'T99']), 2);
    assert.match(r.failures.join('\n'), /unknown patch 'T99'/);
});

test('an exempt id that is not in the registry fails', () => {
    const r = evaluate({ ...cfg, patches: { ...cfg.patches, exempt: { P3: 'x', P7: 'y' } } }, parseRegistry(registryMd), new Set(['P1', 'T3']), 2);
    assert.match(r.failures.join('\n'), /exempt patch P7 is not in the registry/);
});

test('too few bats tests fails', () => {
    const r = evaluate(cfg, parseRegistry(registryMd), new Set(['P1', 'T3']), 1);
    assert.match(r.failures.join('\n'), /bats: 1 tests is below the 2 floor/);
});

test('missing floors fail instead of passing silently', () => {
    const r = evaluate({ patches: {}, bats: {} }, parseRegistry(registryMd), new Set(), 0);
    assert.equal(r.failures.length, 2);
    assert.match(r.failures.join('\n'), /no floor configured/);
});

test('CLI exits 1 on a root with an untested patch', () => {
    const root = mkdtempSync(join(tmpdir(), 'cov-gate-'));
    try {
        mkdirSync(join(root, 'tests', 'unit'), { recursive: true });
        writeFileSync(join(root, 'FORK-PATCHES.md'), '### P1 — org\n### T1 — zfs\n');
        writeFileSync(join(root, 'tests', 'unit', 'a.bats'), '# covers: P1\n@test "x" {\n}\n');
        writeFileSync(
            join(root, '.coverage-thresholds.json'),
            JSON.stringify({ registry: 'FORK-PATCHES.md', testsDir: 'tests/unit', patches: { floor: { percent: 100 } }, bats: { floor: { tests: 1 } } })
        );
        const r = spawnSync('node', [resolve(dirname(fileURLToPath(import.meta.url)), '..', 'coverage-gate.mjs'), '--root', root], { encoding: 'utf8' });
        assert.equal(r.status, 1);
        assert.match(r.stderr, /untested: T1/);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

const lcovText = [
    'TN:',
    'SF:.claude/hooks/guard-bash.mjs',
    'DA:1,1',
    'LH:95',
    'LF:100',
    'end_of_record',
    'SF:.claude/hooks/shell-reader.mjs',
    'LF:10',
    'end_of_record',
].join('\n');
const lcovCfg = { lcov_areas: { guard: { file: '.claude/hooks/guard-bash.mjs', ceiling: { missing_lines: 5 } } } };

test('parseLcov reads one record per SF and keeps a missing LH absent', () => {
    assert.deepEqual(parseLcov(lcovText), [
        { file: '.claude/hooks/guard-bash.mjs', covered_lines: '95', total_lines: '100' },
        { file: '.claude/hooks/shell-reader.mjs', total_lines: '10' },
    ]);
});

test('lcov ceiling passes at the ceiling and fails one line above it', () => {
    const files = parseLcov(lcovText);
    const ok = evaluateLcov(lcovCfg, files);
    assert.deepEqual(ok.failures, []);
    assert.match(renderTable(ok.rows), /\| guard \| 5 of 100 lines run by no test \| at most 5 \| ok \|/);
    const bad = evaluateLcov({ lcov_areas: { guard: { ...lcovCfg.lcov_areas.guard, ceiling: { missing_lines: 4 } } } }, files);
    assert.match(bad.failures.join('\n'), /guard: 5 of 100 lines are run by no test, above the ceiling of 4/);
    assert.match(renderTable(bad.rows), /ABOVE CEILING/);
});

test('lcov ceiling fails instead of passing on a missing count, file, ceiling or report', () => {
    const files = parseLcov(lcovText);
    const r = evaluateLcov(
        {
            lcov_areas: {
                reader: { file: '.claude/hooks/shell-reader.mjs', ceiling: { missing_lines: 0 } },
                gone: { file: 'scripts/nope.mjs', ceiling: { missing_lines: 0 } },
                noCeiling: { file: '.claude/hooks/guard-bash.mjs' },
            },
        },
        files
    );
    const all = r.failures.join('\n');
    assert.match(all, /reader: LF\/LH not present/);
    assert.match(all, /gone: 0 lcov records match scripts\/nope\.mjs/);
    assert.match(all, /noCeiling: ceiling\.missing_lines must be a non-negative integer/);
    assert.deepEqual(evaluateLcov(lcovCfg, null).failures, ['no lcov report']);
    assert.deepEqual(evaluateLcov({}, files).failures, ['no lcov_areas configured']);
});

test('CLI --lcov exits 1 above the ceiling and when the report is missing', () => {
    const root = mkdtempSync(join(tmpdir(), 'cov-gate-'));
    const gate = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'coverage-gate.mjs');
    try {
        writeFileSync(join(root, '.coverage-thresholds.json'), JSON.stringify(lcovCfg));
        writeFileSync(join(root, 'node.lcov'), lcovText.replace('LH:95', 'LH:90'));
        const above = spawnSync('node', [gate, '--root', root, '--lcov', 'node.lcov'], { encoding: 'utf8' });
        assert.equal(above.status, 1);
        assert.match(above.stderr, /10 of 100 lines are run by no test, above the ceiling of 5/);
        // a bare trailing --lcov must not fall back to the patch check
        const bare = spawnSync('node', [gate, '--root', root, '--lcov'], { encoding: 'utf8' });
        assert.equal(bare.status, 1);
        assert.match(bare.stderr, /no lcov report at/);
        writeFileSync(join(root, 'node.lcov'), lcovText);
        const ok = spawnSync('node', [gate, '--root', root, '--lcov', 'node.lcov'], { encoding: 'utf8' });
        assert.equal(ok.status, 0, ok.stderr);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test('parseLcov keeps a record that has no end_of_record, and never adds a null', () => {
    assert.deepEqual(parseLcov('SF:a.mjs\nLF:4\nLH:3'), [{ file: 'a.mjs', total_lines: '4', covered_lines: '3' }]);
    assert.deepEqual(parseLcov('SF:a.mjs\nLF:4\nLH:3\nend_of_record\nSF:b.mjs\nLF:2'), [
        { file: 'a.mjs', total_lines: '4', covered_lines: '3' },
        { file: 'b.mjs', total_lines: '2' },
    ]);
    assert.deepEqual(parseLcov('SF:a.mjs\nLF:4\nLH:3\nend_of_record'), [{ file: 'a.mjs', total_lines: '4', covered_lines: '3' }]);
    // counts outside any SF record belong to no file
    assert.deepEqual(parseLcov('LF:4\nLH:3\nend_of_record'), []);
});

test('evaluateLcov refuses a missing, empty or malformed lcov_areas section and returns no rows', () => {
    const files = parseLcov(lcovText);
    const want = ['no lcov_areas configured'];
    for (const bad of [undefined, null, {}, { lcov_areas: null }, { lcov_areas: undefined }, { lcov_areas: {} }, { lcov_areas: 'abc' }, { lcov_areas: 5 }, { lcov_areas: true }]) {
        const r = evaluateLcov(bad, files);
        assert.deepEqual(r.failures, want, JSON.stringify(bad));
        assert.deepEqual(r.rows, [], JSON.stringify(bad));
    }
    const noReport = evaluateLcov(lcovCfg, null);
    assert.deepEqual(noReport.failures, ['no lcov report']);
    assert.deepEqual(noReport.rows, []);
});

test('evaluateLcov rejects an area that is null or has a missing, negative or non-integer ceiling', () => {
    const files = parseLcov(lcovText);
    const file = '.claude/hooks/guard-bash.mjs';
    const ceilingMsg = /must be a non-negative integer/;
    for (const area of [null, {}, { file }, { file, ceiling: null }, { file, ceiling: {} }, { file, ceiling: { missing_lines: -1 } }, { file, ceiling: { missing_lines: 1.5 } }, { file, ceiling: { missing_lines: '5' } }]) {
        const r = evaluateLcov({ lcov_areas: { guard: area } }, files);
        assert.equal(r.failures.length, 1, JSON.stringify(area));
        assert.match(r.failures[0], ceilingMsg, JSON.stringify(area));
        assert.deepEqual(r.rows, [], JSON.stringify(area));
    }
});

test('evaluateLcov accepts a ceiling of zero when every line is run', () => {
    const files = parseLcov('SF:a.mjs\nLF:7\nLH:7\nend_of_record');
    const r = evaluateLcov({ lcov_areas: { a: { file: 'a.mjs', ceiling: { missing_lines: 0 } } } }, files);
    assert.deepEqual(r.failures, []);
    assert.equal(r.rows.length, 1);
    assert.equal(r.rows[0].ok, true);
});

test('evaluateLcov needs a file string and reports a missing one by name', () => {
    const files = parseLcov('SF:\nLF:1\nLH:1\nend_of_record\nSF:dir/5\nLF:1\nLH:1\nend_of_record\nSF:dir/null\nLF:1\nLH:1\nend_of_record');
    const ceiling = { missing_lines: 9 };
    const r = evaluateLcov(
        {
            lcov_areas: {
                absent: { ceiling },
                empty: { file: '', ceiling },
                number: { file: 5, ceiling },
                nul: { file: null, ceiling },
            },
        },
        files
    );
    assert.deepEqual(r.rows, []);
    assert.deepEqual(r.failures, [
        'absent: 0 lcov records match (no file configured)',
        'empty: 0 lcov records match ',
        'number: 0 lcov records match 5',
        'nul: 0 lcov records match (no file configured)',
    ]);
});

test('evaluateLcov matches a file by exact name or by a path-boundary suffix, and only when exactly one record matches', () => {
    const rec = (file) => `SF:${file}\nLF:10\nLH:10\nend_of_record`;
    const ceiling = { missing_lines: 0 };
    const run = (want, ...names) => evaluateLcov({ lcov_areas: { a: { file: want, ceiling } } }, parseLcov(names.map(rec).join('\n')));
    assert.deepEqual(run('scripts/x.mjs', 'scripts/x.mjs').failures, []);
    assert.deepEqual(run('scripts/x.mjs', '/work/repo/scripts/x.mjs').failures, []);
    // the suffix must begin at a path separator, and a prefix is not a match
    assert.deepEqual(run('x.mjs', 'scripts/ax.mjs').failures, ['a: 0 lcov records match x.mjs']);
    assert.deepEqual(run('scripts/x.mjs', 'scripts/x.mjs.bak').failures, ['a: 0 lcov records match scripts/x.mjs']);
    assert.deepEqual(run('scripts', 'scripts/x.mjs').failures, ['a: 0 lcov records match scripts']);
    assert.deepEqual(run('scripts/x.mjs', 'scripts/x.mjs', 'repo/scripts/x.mjs').failures, ['a: 2 lcov records match scripts/x.mjs']);
});

test('evaluateLcov fails a record whose LF or LH is empty, absent, negative, non-numeric or inconsistent', () => {
    const area = { lcov_areas: { a: { file: 'a.mjs', ceiling: { missing_lines: 1000 } } } };
    const run = (...lines) => evaluateLcov(area, parseLcov(['SF:a.mjs', ...lines, 'end_of_record'].join('\n')));
    const notPresent = ['a: LF/LH not present in the lcov record'];
    for (const lines of [['LF:', 'LH:'], ['LF:10', 'LH:'], ['LF:', 'LH:0'], ['LF:10'], ['LH:10'], [], ['LF:10', 'LH:-1'], ['LF:10', 'LH:11'], ['LF:10', 'LH:x'], ['LF:x', 'LH:1'], ['LF:10', 'LH:1.5']]) {
        const r = run(...lines);
        assert.deepEqual(r.failures, notPresent, lines.join(' '));
        assert.deepEqual(r.rows, [], lines.join(' '));
    }
    // the boundaries stay valid: no line run, and every line run
    assert.deepEqual(run('LF:10', 'LH:0').failures, []);
    assert.deepEqual(run('LF:10', 'LH:10').failures, []);
    assert.deepEqual(run('LF:0', 'LH:0').failures, []);
});

test('CLI --lcov with a bare trailing flag names no file in its message', () => {
    const root = mkdtempSync(join(tmpdir(), 'cov-gate-'));
    const gate = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'coverage-gate.mjs');
    try {
        writeFileSync(join(root, '.coverage-thresholds.json'), JSON.stringify(lcovCfg));
        const bare = spawnSync('node', [gate, '--root', root, '--lcov'], { encoding: 'utf8' });
        assert.equal(bare.status, 1);
        assert.match(bare.stderr, /^ {2}- no lcov report at $/m);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

// The floor only stops deleted tests while it stays near the real count: at 25
// it would have let 81 of 106 tests go. A quarter of headroom keeps most pull
// requests that add tests from having to touch it.
test('the bats test floor in .coverage-thresholds.json is at least 80% of the tests in tests/unit', () => {
    const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
    const real = JSON.parse(readFileSync(join(root, '.coverage-thresholds.json'), 'utf8'));
    const dir = join(root, real.testsDir);
    const count = readdirSync(dir)
        .filter((name) => name.endsWith('.bats'))
        .reduce((sum, name) => sum + parseBats(readFileSync(join(dir, name), 'utf8')).tests, 0);
    const floor = real.bats.floor.tests;
    assert.ok(count > 0, `no bats tests found in ${dir}`);
    assert.ok(
        floor >= count * 0.8,
        `the floor of ${floor} is too far below the ${count} bats tests; set bats.floor.tests to about ${Math.floor(count * 0.95)} and bats.measured.tests to ${count}`
    );
});
