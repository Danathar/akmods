import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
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
