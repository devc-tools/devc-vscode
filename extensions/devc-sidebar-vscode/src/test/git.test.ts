import * as assert from 'node:assert';
import { branchProblem, normalizeRemote, parseRemotes, parseStatus, readGit, repoName, worktreePath, type Exec } from '../git';

suite('git', () => {
	test('repoName', () => {
		assert.strictEqual(repoName('/w/devc-tools/.git'), 'devc-tools');
		assert.strictEqual(repoName('/w/proj/.bare'), 'proj');
		assert.strictEqual(repoName('/srv/repo.git'), 'repo');
	});

	test('parseStatus', () => {
		const s = parseStatus([
			'# branch.oid abc', '# branch.head main', '# branch.upstream origin/main', '# branch.ab +2 -1',
			'1 .M N... 100644 100644 100644 a b src/x.ts', '? new.txt', '',
		].join('\n'));
		assert.deepStrictEqual(s, { branch: 'main', ahead: 2, behind: 1, changes: 2 });
		assert.strictEqual(parseStatus('# branch.head (detached)\n').branch, 'detached');
	});

	test('readGit runs on the machine; a worktree is its main checkout\'s repo', async () => {
		const calls: [string[], string, string | null][] = [];
		const exec: Exec = async (argv, cwd, machine) => {
			calls.push([argv, cwd, machine]);
			return argv[1] === 'rev-parse'
				? { code: 0, stdout: '/w/a/.git\n/w/a-wt\n', stderr: '' }
				: argv[1] === 'config'
					? { code: 0, stdout: 'remote.origin.url git@github.com:o/a.git\nremote.up.url https://github.com/up/a\n', stderr: '' }
					: { code: 0, stdout: '# branch.head feat\n', stderr: '' };
		};
		const g = await readGit(exec, '/w/a-wt/src', 'm');
		assert.deepStrictEqual(g, {
			repoKey: '["m","/w/a/.git"]', name: 'a', top: '/w/a-wt', common: '/w/a/.git', linked: true, branch: 'feat', ahead: 0, behind: 0, changes: 0,
			remotes: ['github.com/o/a', 'github.com/up/a'],
		});
		assert.deepStrictEqual(calls.map((c) => c[2]), ['m', 'm', 'm']);
		const none: Exec = async (argv) => argv[1] === 'rev-parse'
			? { code: 0, stdout: '/w/b/.git\n/w/b\n', stderr: '' }
			: argv[1] === 'config' ? { code: 1, stdout: '', stderr: '' } : { code: 0, stdout: '', stderr: '' };
		assert.deepStrictEqual((await readGit(none, '/w/b', null))?.remotes, []);
	});

	test('normalizeRemote: one form per repo whatever the transport', () => {
		for (const u of ['git@github.com:o/r.git', 'https://github.com/o/r', 'https://user@GitHub.com/o/r.git/', 'ssh://git@github.com:22/o/r.git', 'git://github.com/o/r']) {
			assert.strictEqual(normalizeRemote(u), 'github.com/o/r', u);
		}
		assert.strictEqual(normalizeRemote('file:///Users/me/r'), '/Users/me/r');
		assert.strictEqual(normalizeRemote('/Users/me/r/.git'), '/Users/me/r');
		assert.deepStrictEqual(parseRemotes('remote.a.url git@github.com:o/r\nremote.b.url https://github.com/o/r.git\n'), ['github.com/o/r']);
	});

	test('readGit: not a repo is null, other failures throw', async () => {
		const notRepo: Exec = async () => ({ code: 128, stdout: '', stderr: 'fatal: not a git repository' });
		assert.strictEqual(await readGit(notRepo, '/tmp', null), null);
		const broken: Exec = async () => ({ code: 127, stdout: '', stderr: 'git: not found' });
		await assert.rejects(readGit(broken, '/tmp', null), /git: not found/);
	});

	test('branchProblem: plain names pass; spaces, leading dash, .. and git specials fail', () => {
		for (const ok of ['feature', 'DH-123_fix-it', 'feat/x', 'a.b']) {
			assert.strictEqual(branchProblem(ok), undefined, ok);
		}
		for (const bad of ['', '  ', 'a b', '-x', 'a..b', 'a~1', 'a^', 'a:b', 'a?', 'a*', 'a[', 'a\\b', 'a@{b', 'a/', '/a', 'a//b', 'x.lock']) {
			assert.ok(branchProblem(bad), bad);
		}
	});

	test('worktreePath: beside the checkout in <name>.worktrees, slashes as -', () => {
		assert.strictEqual(worktreePath('/w/app', 'feat/x'), '/w/app.worktrees/feat-x');
		assert.strictEqual(worktreePath('/w/app/', 'fix'), '/w/app.worktrees/fix');
	});
});
