import * as assert from 'node:assert';
import { branchProblem, normalizeRemote, parseChanged, parseRepoStatus, parseStatuses, parseRemotes, parseStatus, parseWorktreeBranches, readGit, repoName, worktreeAddArgv, worktreeBranches, worktreePath, type Exec } from '../git';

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
	test('worktreeBranches: free local ones, then remote-only ones as their local name', () => {
		const refs = [
			'refs/heads/main\0aaa\0m', 'refs/heads/feat/a\0bbb\0a', 'refs/heads/taken\0ccc\0t',
			'refs/remotes/origin/HEAD\0aaa\0m', 'refs/remotes/origin/main\0aaa\0m', 'refs/remotes/origin/feat/b\0ddd\0b',
			'refs/remotes/up/feat/b\0eee\0b2', 'refs/remotes/origin/taken\0ccc\0t', '',
		].join('\n');
		const taken = parseWorktreeBranches('worktree /w/a\nHEAD aaa\nbranch refs/heads/main\n\nworktree /w/a.worktrees/taken\nHEAD ccc\nbranch refs/heads/taken\n\nworktree /w/d\nHEAD fff\ndetached\n');
		assert.deepStrictEqual([...taken], ['main', 'taken']);
		assert.deepStrictEqual(worktreeBranches(refs, taken), [
			{ name: 'feat/a', remote: null, oid: 'bbb', subject: 'a' },
			{ name: 'feat/b', remote: 'origin/feat/b', oid: 'ddd', subject: 'b' },
		]);
	});

	test('worktreeAddArgv: local as is, remote as a tracking branch, new from HEAD', () => {
		assert.deepStrictEqual(worktreeAddArgv('/p', 'x', { name: 'x', remote: null, oid: '', subject: '' }), ['git', 'worktree', 'add', '--', '/p', 'x']);
		assert.deepStrictEqual(worktreeAddArgv('/p', 'x', { name: 'x', remote: 'origin/x', oid: '', subject: '' }), ['git', 'worktree', 'add', '--track', '-b', 'x', '--', '/p', 'origin/x']);
		assert.deepStrictEqual(worktreeAddArgv('/p', 'x', null), ['git', 'worktree', 'add', '-b', 'x', '--', '/p']);
	});

	test('parseChanged: modified, renamed, deleted, added, untracked', () => {
		// As git 2.x prints it for: echo >>a; git mv b b2; rm c; git add staged; touch new.
		assert.deepStrictEqual(parseChanged(' M a\0R  b2\0b\0 D c\0A  staged\0?? new\0'), [
			{ path: 'a', added: false, deleted: false },
			{ path: 'b2', added: false, deleted: false, from: 'b' },
			{ path: 'c', added: false, deleted: true },
			{ path: 'staged', added: true, deleted: false },
			{ path: 'new', added: true, deleted: false },
		]);
		assert.deepStrictEqual(parseChanged(''), []);
	});
	test('parseStatuses: a status per folder, none for one git cannot read', () => {
		const out = '\x1e/w/a\n# branch.oid e18a\n# branch.head main\n# branch.ab +2 -1\n1 .M N... 100644 100644 100644 7898 7898 a\n? new\n'
			+ '\x1e/w/clean\n# branch.oid 1\n# branch.head x\n\x1e/w/notgit\n';
		assert.deepStrictEqual([...parseStatuses(out)], [
			['/w/a', { ahead: 2, behind: 1, changes: 2 }],
			['/w/clean', { ahead: 0, behind: 0, changes: 0 }],
		]);
	});
	test('parseRepoStatus: v2 entries, branch, merge state', () => {
		// Real output: a staged rename, a modified path with a space, added then modified, untracked.
		const z = '# branch.oid 6030|# branch.head main|# branch.upstream origin/main|# branch.ab +2 -1|'
			+ '2 R. N... 100644 100644 100644 7898 7898 R100 a2|a|'
			+ '1 .M N... 100644 100644 100644 6178 6178 b c|'
			+ '1 AM N... 000000 100644 100644 0000 b478 st|'
			+ 'u UU N... 100644 100644 100644 100644 1 2 3 x y|? new|';
		const s = parseRepoStatus(z.replace(/\|/g, '\0') + '\x1emerge\x1eMerge branch x\n\n# Conflicts:\n#\tx y\n');
		assert.deepStrictEqual(s, {
			oid: '6030', branch: 'main', upstream: 'origin/main', ahead: 2, behind: 1, state: 'merge', mergeMessage: 'Merge branch x',
			entries: [
				{ kind: 'changed', x: 'R', y: '.', path: 'a2', from: 'a' },
				{ kind: 'changed', x: '.', y: 'M', path: 'b c' },
				{ kind: 'changed', x: 'A', y: 'M', path: 'st' },
				{ kind: 'conflict', x: 'U', y: 'U', path: 'x y' },
				{ kind: 'untracked', x: '?', y: '?', path: 'new' },
			],
		});
		const fresh = parseRepoStatus('# branch.oid (initial)\0# branch.head main\0\x1e\x1e');
		assert.strictEqual(fresh.oid, null);
		assert.strictEqual(fresh.branch, 'main');
		assert.strictEqual(parseRepoStatus('# branch.oid 1\0# branch.head (detached)\0').branch, null);
	});
});
