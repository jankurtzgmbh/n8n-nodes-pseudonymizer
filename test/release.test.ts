import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const SCRIPT = resolve('scripts/check-release.sh');

/** Runs the release check in a small repository of its own. */
function check(tag: string, { changelog = '## [1.2.3]\n', onMain = true } = {}): { ok: boolean; output: string } {
	const cwd = mkdtempSync(join(tmpdir(), 'release-'));
	try {
		const git = (...args: string[]) =>
			execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, stdio: 'pipe' });
		git('init', '-q');
		writeFileSync(join(cwd, 'package.json'), '{ "version": "1.2.3" }');
		writeFileSync(join(cwd, 'CHANGELOG.md'), changelog);
		git('add', '.');
		git('commit', '-qm', 'first');
		git('update-ref', 'refs/remotes/origin/main', 'HEAD');
		if (!onMain) git('commit', '-qm', 'not merged', '--allow-empty');
		const r = spawnSync('bash', [SCRIPT, tag], { cwd, encoding: 'utf8' });
		return { ok: r.status === 0, output: r.stdout + r.stderr };
	} finally {
		rmSync(cwd, { recursive: true });
	}
}

test('Release check: accepts a tag that fits version, changelog and main', () => {
	assert.ok(check('v1.2.3').ok);
});

test('Release check: refuses a wrong tag, a missing changelog section and a commit outside main', () => {
	for (const [result, message] of [
		[check('v1.2.4'), /package\.json has version 1\.2\.3/],
		[check('v1.2.3', { changelog: '## [1.2.2]\n' }), /no section for version 1\.2\.3/],
		[check('v1.2.3', { onMain: false }), /not on main/],
	] as const) {
		assert.equal(result.ok, false);
		assert.match(result.output, message);
	}
});
