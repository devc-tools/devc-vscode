import * as assert from 'node:assert';
import { parseStatus, readGit, repoName, type Exec } from '../git';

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
				: { code: 0, stdout: '# branch.head feat\n', stderr: '' };
		};
		const g = await readGit(exec, '/w/a-wt/src', 'm');
		assert.deepStrictEqual(g, { repoKey: '["m","/w/a/.git"]', name: 'a', top: '/w/a-wt', linked: true, branch: 'feat', ahead: 0, behind: 0, changes: 0 });
		assert.deepStrictEqual(calls.map((c) => c[2]), ['m', 'm']);
	});

	test('readGit: not a repo is null, other failures throw', async () => {
		const notRepo: Exec = async () => ({ code: 128, stdout: '', stderr: 'fatal: not a git repository' });
		assert.strictEqual(await readGit(notRepo, '/tmp', null), null);
		const broken: Exec = async () => ({ code: 127, stdout: '', stderr: 'git: not found' });
		await assert.rejects(readGit(broken, '/tmp', null), /git: not found/);
	});
});
