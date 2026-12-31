#!/usr/bin/env node
// Coverage gate for the shell-heavy akmods fork.
//
// Line coverage (kcov) says little here: the fork's behaviour lives in Justfile
// recipes and container-only build scripts. What protects the fork is that every
// patch in FORK-PATCHES.md that can be tested has a bats test pinning it. So the
// gate measures:
//   1. patch coverage: active, non-exempt patches (### P1 / ### T3 headings in
//      FORK-PATCHES.md) that have at least one `# covers: <id>` tag directly above
//      an `@test` in tests/unit/*.bats, against a percentage floor;
//   2. a floor on the total number of bats tests (guards against deleting tests),
//      which must itself be at least 80% of that number, so it is raised as tests
//      are added;
//   3. tags that name no known patch (typos, patches removed from the registry)
//      are failures, so tags cannot rot.
// Thresholds live in .coverage-thresholds.json.
//
// With `--lcov <file>` the gate instead reads an lcov report (SF/LF/LH records,
// as `node --test --test-reporter=lcov` writes) and checks only the ceilings in
// the `lcov_areas` section: the most lines of each file that no node test runs.
// A ceiling catches a new refusal in the Bash guard that no test reaches, which
// a few lines in a file of thousands never show as a percentage drop.
// Usage: node scripts/coverage-gate.mjs [--config <file>] [--root <dir>] [--lcov <file>]
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';

/** @returns {{id: string, retired: boolean}[]} patches from FORK-PATCHES.md headings */
export function parseRegistry(markdown) {
    const patches = [];
    for (const line of markdown.split('\n')) {
        const m = /^###\s+([PT]\d+)\b(.*)$/.exec(line);
        if (!m) continue;
        patches.push({ id: m[1], retired: /retired/i.test(m[2]) });
    }
    return patches;
}

/**
 * @param {string} bats contents of one .bats file
 * @returns {{tags: Set<string>, tests: number}} tags that sit directly above an @test, and the @test count
 */
export function parseBats(bats) {
    const tags = new Set();
    let tests = 0;
    let pending = [];
    for (const line of bats.split('\n')) {
        const cover = /^#\s*covers:\s*(.+?)\s*$/.exec(line);
        if (cover) {
            pending.push(...cover[1].split(/[\s,]+/).filter(Boolean));
            continue;
        }
        if (/^@test\s/.test(line)) {
            tests += 1;
            for (const t of pending) tags.add(t);
            pending = [];
        } else if (line.trim() !== '') {
            pending = [];
        }
    }
    return { tags, tests };
}

/**
 * @param {object} cfg parsed .coverage-thresholds.json
 * @param {{id: string, retired: boolean}[]} patches
 * @param {Set<string>} tags
 * @param {number} testCount
 */
export function evaluate(cfg, patches, tags, testCount) {
    const failures = [];
    const rows = [];
    const exempt = cfg.patches?.exempt ?? {};
    const extra = new Set(cfg.patches?.extraTags ?? []);
    const known = new Set(patches.map((p) => p.id));

    for (const id of Object.keys(exempt)) {
        if (!known.has(id)) failures.push(`exempt patch ${id} is not in the registry`);
    }
    for (const t of tags) {
        if (!known.has(t) && !extra.has(t)) {
            failures.push(`tests tag unknown patch '${t}' (not in the registry or extraTags)`);
        }
    }

    const required = patches.filter((p) => !p.retired && !(p.id in exempt));
    const covered = required.filter((p) => tags.has(p.id));
    const missing = required.filter((p) => !tags.has(p.id)).map((p) => p.id);
    const pct = required.length === 0 ? 0 : (covered.length / required.length) * 100;
    const pctFloor = cfg.patches?.floor?.percent;
    if (typeof pctFloor !== 'number') {
        failures.push('patches.floor.percent: no floor configured');
    } else {
        const ok = pct >= pctFloor;
        rows.push({ area: 'fork patches with a bats test', measured: `${pct.toFixed(2)}% (${covered.length}/${required.length})`, floor: `${pctFloor}%`, ok });
        if (!ok) {
            failures.push(`patches: ${pct.toFixed(2)}% is below the ${pctFloor}% floor; untested: ${missing.join(', ')}`);
        }
    }

    const testFloor = cfg.bats?.floor?.tests;
    if (typeof testFloor !== 'number') {
        failures.push('bats.floor.tests: no floor configured');
    } else {
        const enough = testCount >= testFloor;
        // 80% of the count, rounded up, in integers so the boundary is exact.
        const lowest = Math.ceil((testCount * 4) / 5);
        const close = testFloor >= lowest;
        rows.push({ area: 'bats tests', measured: String(testCount), floor: String(testFloor), ok: enough && close, failText: enough ? 'FLOOR TOO LOW' : 'BELOW FLOOR' });
        if (!enough) failures.push(`bats: ${testCount} tests is below the ${testFloor} floor`);
        if (!close) {
            failures.push(`bats: the ${testFloor} floor is under 80% of the ${testCount} tests; raise bats.floor.tests in .coverage-thresholds.json to at least ${lowest}`);
        }
    }
    return { rows, failures };
}

export function renderTable(rows) {
    const lines = ['| area | measured | floor | status |', '| --- | ---: | ---: | --- |'];
    for (const r of rows) {
        lines.push(`| ${r.area} | ${r.measured} | ${r.floor} | ${r.ok ? 'ok' : (r.failText ?? 'BELOW FLOOR')} |`);
    }
    return lines.join('\n');
}

/**
 * Parses an lcov report into [{ file, covered_lines, total_lines }], one per SF
 * record. A record missing LF or LH keeps that count absent, so evaluateLcov
 * fails it instead of passing it.
 */
export function parseLcov(text) {
    const files = [];
    let cur = null;
    for (const line of text.split(/\r?\n/)) {
        if (line.startsWith('SF:')) cur = { file: line.slice(3) };
        else if (cur && line.startsWith('LF:')) cur.total_lines = line.slice(3);
        else if (cur && line.startsWith('LH:')) cur.covered_lines = line.slice(3);
        else if (cur && line === 'end_of_record') {
            files.push(cur);
            cur = null;
        }
    }
    if (cur) files.push(cur);
    return files;
}

/**
 * Checks the `lcov_areas` ceilings: for each area, total_lines - covered_lines
 * of its file must not exceed ceiling.missing_lines.
 * @param {object} cfg parsed .coverage-thresholds.json
 * @param {{file: string, covered_lines?: string, total_lines?: string}[]|null} files parsed lcov (null = no report)
 * @returns {{rows: object[], failures: string[]}}
 */
export function evaluateLcov(cfg, files) {
    const rows = [];
    const failures = [];
    const areas = cfg?.lcov_areas;
    if (!areas || typeof areas !== 'object' || Object.keys(areas).length === 0) {
        return { rows, failures: ['no lcov_areas configured'] };
    }
    if (!files) return { rows, failures: ['no lcov report'] };
    for (const [area, a] of Object.entries(areas)) {
        const max = a?.ceiling?.missing_lines;
        if (!Number.isInteger(max) || max < 0) {
            failures.push(`${area}: ceiling.missing_lines must be a non-negative integer`);
            continue;
        }
        const want = a?.file;
        const matches = typeof want === 'string' && want ? files.filter((f) => f.file === want || f.file.endsWith(`/${want}`)) : [];
        if (matches.length !== 1) {
            failures.push(`${area}: ${matches.length} lcov records match ${want ?? '(no file configured)'}`);
            continue;
        }
        const num = (v) => (v === undefined || v === '' ? NaN : Number(v));
        const total = num(matches[0].total_lines);
        const covered = num(matches[0].covered_lines);
        if (!Number.isInteger(total) || !Number.isInteger(covered) || covered < 0 || covered > total) {
            failures.push(`${area}: LF/LH not present in the lcov record`);
            continue;
        }
        const missing = total - covered;
        const ok = missing <= max;
        rows.push({ area, measured: `${missing} of ${total} lines run by no test`, floor: `at most ${max}`, ok, failText: 'ABOVE CEILING' });
        if (!ok) failures.push(`${area}: ${missing} of ${total} lines are run by no test, above the ceiling of ${max}`);
    }
    return { rows, failures };
}

function loadBats(dir) {
    const tags = new Set();
    let tests = 0;
    for (const name of readdirSync(dir).filter((n) => n.endsWith('.bats')).sort()) {
        const r = parseBats(readFileSync(join(dir, name), 'utf8'));
        r.tags.forEach((t) => tags.add(t));
        tests += r.tests;
    }
    return { tags, tests };
}

function main(argv) {
    const arg = (name, dflt) => {
        const i = argv.indexOf(name);
        return i >= 0 ? argv[i + 1] : dflt;
    };
    const root = resolve(arg('--root', process.cwd()));
    const cfg = JSON.parse(readFileSync(resolve(root, arg('--config', '.coverage-thresholds.json')), 'utf8'));
    if (argv.includes('--lcov')) {
        // A bare trailing --lcov must not fall back to the patch check and pass.
        const lcovFile = arg('--lcov') ?? '';
        const p = resolve(root, lcovFile);
        const files = lcovFile && existsSync(p) ? parseLcov(readFileSync(p, 'utf8')) : null;
        const r = evaluateLcov(cfg, files);
        report(r.rows, files ? r.failures : [`no lcov report at ${lcovFile}`]);
        return;
    }
    const patches = parseRegistry(readFileSync(resolve(root, cfg.registry), 'utf8'));
    const { tags, tests } = loadBats(resolve(root, cfg.testsDir));
    const { rows, failures } = evaluate(cfg, patches, tags, tests);
    report(rows, failures);
}

function report(rows, failures) {
    console.log(renderTable(rows));
    if (failures.length) {
        console.error('\nCoverage gate FAILED:');
        for (const f of failures) console.error(`  - ${f}`);
        process.exit(1);
    }
    console.log('\nCoverage gate passed.');
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
    main(process.argv.slice(2));
}
