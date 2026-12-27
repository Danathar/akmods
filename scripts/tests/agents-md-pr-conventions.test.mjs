// AGENTS.md "PR conventions" tells an agent session that its pull request needs
// a linked issue before it merges, including when the issue is opened under the
// owner's account. scripts/ai-audit-report.mjs fails an agent pull request with
// no resolved closing issue (its `No issue` escape only covers pull requests the
// Hive App opened), so the weekly audit can go red on a change the agents were
// never told about. This test holds that bullet in place, right after the
// "Open with `gh pr create ...`" bullet it belongs with.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..', '..');
const lines = fs.readFileSync(path.join(repoRoot, 'AGENTS.md'), 'utf8').split('\n');

const EXPECTED =
    'A pull request from an agent session needs a linked issue (`Closes #N`) before it merges, including one ' +
    "opened under the owner's account: file the issue first. The weekly agent audit accepts a `No issue: <reason>` " +
    'line only on pull requests the Hive App opened.';

test('AGENTS.md PR conventions require a linked issue for agent pull requests', () => {
    const start = lines.indexOf('## PR conventions');
    assert.notEqual(start, -1, 'AGENTS.md has no "## PR conventions" heading');
    const end = lines.findIndex((l, i) => i > start && /^#{1,3} /.test(l));
    const section = lines.slice(start + 1, end === -1 ? undefined : end);

    const openAt = section.findIndex((l) => l.startsWith('- Open with `gh pr create'));
    assert.notEqual(openAt, -1, 'PR conventions has no "Open with `gh pr create`" bullet');

    // The next top-level bullet after the "Open with" bullet, with its wrapped lines.
    const bulletAt = section.findIndex((l, i) => i > openAt && l.startsWith('- '));
    assert.notEqual(bulletAt, -1, 'no bullet follows the "Open with `gh pr create`" bullet');
    const wrapped = [section[bulletAt]];
    for (let i = bulletAt + 1; i < section.length && section[i].startsWith('  '); i++) wrapped.push(section[i]);
    const text = wrapped.map((l) => l.replace(/^- /, '').trim()).join(' ');

    assert.equal(text, EXPECTED, 'the linked-issue bullet must follow the "Open with" bullet, word for word');
});
