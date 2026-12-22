import * as assert from 'node:assert';
import { branchProblem, normalizeRemote, parseChanged, parseRepoStatus, parseStatuses, parseRemotes, parseStatus, folderProblem, parseSources, parseWorktreeList, readGit, repoName, targetProblem, worktreeAddArgv, worktreeFolderName, worktreeHome, type Exec, type WorktreeSource } from '../git';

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

	test('worktreeHome: beside a main checkout, in a hidden bare repo\'s folder, beside a bare repo', () => {
		assert.strictEqual(worktreeHome('/w/app/.git'), '/w/app.worktrees');
		assert.strictEqual(worktreeHome('/w/proj/.bare'), '/w/proj');
		assert.strictEqual(worktreeHome('/srv/app.git'), '/srv/app.worktrees');
		assert.strictEqual(worktreeHome('/srv/app'), '/srv/app.worktrees');
	});

	test('worktreeFolderName and folderProblem', () => {
		assert.strictEqual(worktreeFolderName('feat/x/y'), 'feat-x-y');
		assert.strictEqual(folderProblem('feat-x'), undefined);
		for (const bad of ['', 'a/b', '.', '..', '-x']) {
			assert.ok(folderProblem(bad), bad);
		}
	});

	const local = (ref: string, oid = 'o'): WorktreeSource => ({ ref, kind: 'local', local: ref, oid, subject: '' });
	const remote = (ref: string): WorktreeSource => ({ ref, kind: 'remote', local: ref.slice(ref.indexOf('/') + 1), oid: 'o', subject: '' });

	test('parseSources: local branches, then remote ones as their local name, no remote HEAD', () => {
		const refs = ['refs/heads/main\0aaa\0m', 'refs/remotes/origin/HEAD\0aaa\0m', 'refs/remotes/origin/feat/b\0ddd\0b', 'refs/heads/feat/a\0bbb\0a', ''].join('\n');
		assert.deepStrictEqual(parseSources(refs), [
			{ ref: 'main', kind: 'local', local: 'main', oid: 'aaa', subject: 'm' },
			{ ref: 'feat/a', kind: 'local', local: 'feat/a', oid: 'bbb', subject: 'a' },
			{ ref: 'origin/feat/b', kind: 'remote', local: 'feat/b', oid: 'ddd', subject: 'b' },
		]);
	});

	test('parseWorktreeList: branch → folder; a detached worktree has none', () => {
		const list = parseWorktreeList('worktree /w/a\nHEAD aaa\nbranch refs/heads/main\n\nworktree /w/a.worktrees/x\nHEAD ccc\nbranch refs/heads/feat/x\n\nworktree /w/d\nHEAD fff\ndetached\n');
		assert.deepStrictEqual([...list], [['main', '/w/a'], ['feat/x', '/w/a.worktrees/x']]);
	});

	test('targetProblem: not on a worktree; an existing branch only as the source', () => {
		const sources = [local('main'), local('x', 'abc'), remote('origin/x'), remote('origin/y')];
		const worktrees = new Map([['main', '/w/a']]);
		assert.match(targetProblem('main', local('main'), sources, worktrees)!, /already on the worktree at \/w\/a/);
		assert.strictEqual(targetProblem('x', local('x'), sources, worktrees), undefined);
		assert.match(targetProblem('x', remote('origin/x'), sources, worktrees)!, /x exists \(abc\)/);
		assert.strictEqual(targetProblem('y', remote('origin/y'), sources, worktrees), undefined);
		assert.strictEqual(targetProblem('new', local('main'), sources, worktrees), undefined);
		assert.ok(targetProblem('a b', local('main'), sources, worktrees));
	});

	test('worktreeAddArgv: the source as is, a remote\'s name tracking it, else a new branch tracking nothing', () => {
		assert.deepStrictEqual(worktreeAddArgv('/p', 'x', local('x')), ['git', 'worktree', 'add', '--', '/p', 'x']);
		assert.deepStrictEqual(worktreeAddArgv('/p', 'x', remote('origin/x')), ['git', 'worktree', 'add', '--track', '-b', 'x', '--', '/p', 'origin/x']);
		assert.deepStrictEqual(worktreeAddArgv('/p', 'y', remote('origin/x')), ['git', 'worktree', 'add', '--no-track', '-b', 'y', '--', '/p', 'origin/x']);
		assert.deepStrictEqual(worktreeAddArgv('/p', 'y', local('main')), ['git', 'worktree', 'add', '--no-track', '-b', 'y', '--', '/p', 'main']);
		assert.deepStrictEqual(worktreeAddArgv('/p', 'y', { ref: 'HEAD', kind: 'commit', local: '', oid: 'o', subject: '' }), ['git', 'worktree', 'add', '--no-track', '-b', 'y', '--', '/p', 'HEAD']);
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
