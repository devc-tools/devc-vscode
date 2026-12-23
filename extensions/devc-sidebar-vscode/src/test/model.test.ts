import * as assert from 'node:assert';
import type { HcTerminal } from '../hc';
import { buildBoxes, buildCards, discoverable, type Found, folderKey, type GitInfo, headBranch, idleRepos, machineOf, parentOf, parseFound, parseSandboxes, relatedToWorkspace, sessionFolders, tildePath, toRow, workspaceSandboxMachines } from '../model';
import type { LabelPart } from '../protocol';

const subText = (sub: readonly LabelPart[] | undefined): string => (sub ?? []).map((p) => p.text).join(' · ');

function term(address: string, extra: Partial<HcTerminal> = {}): HcTerminal {
	return {
		address, name: null, argv: ['bash'], cwd: '/w', state: 'live', labels: {}, title: '', foreground: null,
		status: null, status_ms: null, turn: 0, created_ms: 1000, ...extra,
	};
}

function git(machine: string | null, top: string, extra: Partial<GitInfo> = {}): GitInfo {
	return {
		repoKey: JSON.stringify([machine, `${top}/.git`]), name: top.split('/').pop()!, top, common: `${top}/.git`, linked: false,
		branch: 'main', ahead: 0, behind: 0, changes: 0, remotes: [], ...extra,
	};
}

suite('model', () => {
	test('machineOf', () => {
		assert.strictEqual(machineOf('t7'), null);
		assert.strictEqual(machineOf('devc-sbx-acme/t7'), 'devc-sbx-acme');
	});

	test('toRow: folder from foreground, label from name, title, program', () => {
		const r = toRow(term('m/t2', { foreground: { pid: 1, name: 'claude', argv: ['claude'], cwd: '/w/app' }, title: '✳ Fix the bug', status: { state: 'blocked', app: 'claude-code' }, status_ms: 5 }));
		assert.strictEqual(r.machine, 'm');
		assert.strictEqual(r.folder, '/w/app');
		assert.strictEqual(r.label, 'Fix the bug');
		assert.deepStrictEqual(r.agent, { app: 'claude-code', state: 'blocked', since: 5, msg: null });
		assert.strictEqual(toRow(term('t3', { title: 't3', foreground: { pid: 1, name: 'bash', argv: [], cwd: '/' } })).label, 'bash');
		assert.strictEqual(toRow(term('t3', { name: 'build' })).label, 'build');
		assert.strictEqual(toRow(term('t4', { status: { state: 'error' } })).agent?.state, 'idle');
	});

	test('cards: one per [machine, top], a folder card per [machine, folder] outside a repo, ranked by urgency', () => {
		const rows = [
			term('t1', { cwd: '/w/a' }),
			term('t2', { cwd: '/w/a/src', status: { state: 'working', app: 'pi' }, status_ms: 10 }),
			term('m/t1', { cwd: '/w/b', status: { state: 'blocked', app: 'claude-code' }, status_ms: 5 }),
			term('t5', { cwd: '/tmp' }),
			term('t6', { cwd: '/w/c' }),
			term('t7', { cwd: '/tmp', created_ms: 2000 }),
			term('m/t8', { cwd: '/tmp' }),
			term('t9', { cwd: '' }),
		].map(toRow);
		const g = new Map<string, GitInfo | null>([
			[folderKey(null, '/w/a'), git(null, '/w/a')],
			[folderKey(null, '/w/a/src'), git(null, '/w/a')],
			[folderKey('m', '/w/b'), git('m', '/w/b')],
			[folderKey(null, '/tmp'), null],
			[folderKey(null, '/w/c'), git(null, '/w/c', { changes: 2 })],
		]);
		const cards = buildCards(rows, g);
		assert.deepStrictEqual(cards.map((c) => [c.machine, c.name]), [['m', 'b'], [null, 'a'], [null, 'c'], [null, 'tmp'], ['m', 'tmp'], [null, 'Other terminals']]);
		assert.deepStrictEqual(cards.map((c) => c.rank), [0, 2, 4, 5, 5, 5]);
		assert.deepStrictEqual(cards[1].rows.map((r) => r.address), ['t2', 't1']);
		const tmp = cards[3];
		assert.deepStrictEqual([tmp.key, tmp.folder, tmp.git, tmp.rows.map((r) => r.address)], [JSON.stringify([null, '/tmp']), '/tmp', null, ['t5', 't7']]);
		assert.strictEqual(cards[5].folder, null);
		const view = buildBoxes(cards, 'none')[0].cards;
		// The parent is left out when it's only /.
		assert.strictEqual(subText(view[3].sub), '');
		assert.deepStrictEqual(view[4].sub, [{ text: 'm', kind: 'machine' }]);
		assert.deepStrictEqual(buildBoxes(cards, 'repo').map((b) => b.name), ['b', 'a', 'c', 'Folders', 'Folders · m']);
	});

	test('parentOf', () => {
		assert.strictEqual(parentOf('/a/b/'), '/a');
		assert.strictEqual(parentOf('/a'), '/');
		assert.strictEqual(parentOf('/'), null);
	});

	test('boxes: by machine puts this computer last; by repo keeps worktrees together', () => {
		const rows = [
			term('t1', { cwd: '/w/a', status: { state: 'done' }, status_ms: 1 }),
			term('m/t1', { cwd: '/w/b' }),
			term('t2', { cwd: '/w/a-wt' }),
		].map(toRow);
		const main = git(null, '/w/a');
		const g = new Map<string, GitInfo | null>([
			[folderKey(null, '/w/a'), main],
			[folderKey(null, '/w/a-wt'), { ...git(null, '/w/a-wt'), repoKey: main.repoKey, name: 'a', linked: true, branch: 'feature' }],
			[folderKey('m', '/w/b'), git('m', '/w/b')],
		]);
		const cards = buildCards(rows, g);
		const byMachine = buildBoxes(cards, 'machine');
		assert.deepStrictEqual(byMachine.map((b) => [b.name, b.kind]), [['m', 'machine'], ['This computer', 'host']]);
		const byRepo = buildBoxes(cards, 'repo');
		assert.deepStrictEqual(byRepo.map((b) => [b.name, b.cards.map((c) => c.name)]), [['a', ['a', 'a-wt']], ['b', ['b']]]);
		assert.deepStrictEqual(byRepo[0].cards[1].sub, [{ text: 'feature', kind: 'branch' }], 'the repo box names the repo');
		assert.deepStrictEqual(buildBoxes(cards, 'none')[0].cards.find((c) => c.name === byRepo[0].cards[1].name)?.sub[0], { text: 'a', kind: 'repo' });
		const list = buildBoxes(cards, 'none');
		assert.strictEqual(list.length, 1);
		assert.strictEqual(subText(list[0].cards.find((c) => c.name === 'b')?.sub), 'main · m');
		assert.deepStrictEqual(list[0].cards[0].top, { status: 'done', count: 1 });
	});

	test('workspace: empty cards for its repos without terminals; related cards on any machine', () => {
		const ws = ['/Users/me/app', '/Users/me/notes'];
		const app = git(null, '/Users/me/app', { remotes: ['github.com/o/app'] });
		const rows = [
			term('t1', { cwd: '/Users/me/app.worktrees/fix' }),
			term('sbx/t1', { cwd: '/home/u/app', status: { state: 'working' }, status_ms: 3 }),
			term('sbx/t2', { cwd: '/home/u/other' }),
			term('t2', { cwd: '/Users/me/notes/x' }),
			term('t3', { cwd: '/tmp' }),
			term('t4', { cwd: '/Users/me/elsewhere' }),
			term('box/t1', { cwd: '/w/app' }),
		].map(toRow);
		const g = new Map<string, GitInfo | null>([
			[folderKey(null, '/Users/me/app'), app],
			[folderKey(null, '/Users/me/notes'), null],
			[folderKey(null, '/Users/me/app.worktrees/fix'), { ...git(null, '/Users/me/app.worktrees/fix'), repoKey: app.repoKey, common: app.common, linked: true }],
			[folderKey('sbx', '/home/u/app'), git('sbx', '/home/u/app', { remotes: ['github.com/o/app'] })],
			[folderKey('sbx', '/home/u/other'), git('sbx', '/home/u/other', { remotes: ['github.com/o/other'] })],
			[folderKey(null, '/Users/me/notes/x'), null],
			[folderKey(null, '/tmp'), null],
			[folderKey(null, '/Users/me/elsewhere'), git(null, '/Users/me/elsewhere')],
			[folderKey('box', '/w/app'), git('box', '/w/app', { remotes: ['/Users/me/app'] })],
		]);
		const cards = buildCards(rows, g, ws);
		const empty = cards.find((c) => c.key === JSON.stringify([null, '/Users/me/app']));
		assert.deepStrictEqual(empty?.rows, []);
		assert.strictEqual(empty?.rank, 5);
		assert.strictEqual(buildCards(rows, g).find((c) => c === empty), undefined);

		const related = relatedToWorkspace(cards, ws, g);
		assert.deepStrictEqual(related.map((c) => [c.machine, c.name]), [
			['sbx', 'app'], ['box', 'app'], [null, 'fix'], [null, 'x'], [null, 'app'],
		]);
		// Folder cards: the one inside a workspace folder, not /tmp.
		assert.deepStrictEqual(related.filter((c) => !c.git).map((c) => c.rows.map((r) => r.address)), [['t2']]);
	});

	test('parseSandboxes: version 1 records only', () => {
		const text = JSON.stringify({ version: 1, sandboxes: [
			{ name: 'sbx-dh', mode: 'volume', home: '/u/sbx/sbx-dh', folder: '/u/sbx/sbx-dh/mount', state: 'running', containerId: 'x' },
			{ name: 'old', older: true },
		] });
		assert.deepStrictEqual(parseSandboxes(text), [{ name: 'sbx-dh', home: '/u/sbx/sbx-dh', folder: '/u/sbx/sbx-dh/mount', mode: 'volume' }]);
		assert.deepStrictEqual(parseSandboxes(JSON.stringify({ version: 2, sandboxes: [] })), []);
		assert.deepStrictEqual(parseSandboxes('nope'), []);
	});

	test('workspaceSandboxMachines: the home, inside it, or around it; not one repo under mount/', () => {
		const sbx = [{ name: 'sbx-dh', home: '/u/sbx/sbx-dh', folder: '/u/sbx/sbx-dh/mount', mode: 'volume' as const }];
		const m = (folders: string[]) => [...workspaceSandboxMachines(folders, sbx)];
		assert.deepStrictEqual(m(['/u/sbx/sbx-dh']), ['devc-sbx-sbx-dh']);
		assert.deepStrictEqual(m(['/u/sbx/sbx-dh/.devcontainer']), ['devc-sbx-sbx-dh']);
		assert.deepStrictEqual(m(['/u/sbx/sbx-dh/mount/']), ['devc-sbx-sbx-dh']);
		assert.deepStrictEqual(m(['/u/sbx']), ['devc-sbx-sbx-dh']);
		assert.deepStrictEqual(m(['/u/sbx/sbx-dh/mount/app']), []);
		assert.deepStrictEqual(m(['/u/sbx/sbx-dh2']), []);
	});

	test('relatedToWorkspace: every card on a workspace sandbox machine', () => {
		const rows = [term('devc-sbx-sbx-dh/t1', { cwd: '/home/dev' }), term('devc-sbx-sbx-dh/t2', { cwd: '/workspaces/app' }), term('devc-sbx-other/t3', { cwd: '/home/dev' })].map(toRow);
		const g = new Map<string, GitInfo | null>([
			[folderKey(null, '/u/sbx/sbx-dh'), git(null, '/u/sbx/sbx-dh')],
			[folderKey('devc-sbx-sbx-dh', '/home/dev'), null],
			[folderKey('devc-sbx-sbx-dh', '/workspaces/app'), git('devc-sbx-sbx-dh', '/workspaces/app')],
			[folderKey('devc-sbx-other', '/home/dev'), null],
		]);
		const ws = ['/u/sbx/sbx-dh'];
		const cards = buildCards(rows, g, ws);
		assert.deepStrictEqual(relatedToWorkspace(cards, ws, g).map((c) => [c.machine, c.name]), [[null, 'sbx-dh']]);
		const related = relatedToWorkspace(cards, ws, g, new Set(['devc-sbx-sbx-dh']));
		assert.deepStrictEqual(related.map((c) => [c.machine, c.name]).sort(), [
			['devc-sbx-sbx-dh', 'dev'], ['devc-sbx-sbx-dh', 'app'], [null, 'sbx-dh'],
		].sort());
	});

	test('parseFound: main checkouts and worktrees (by their gitdir) with their branch; other lines dropped', () => {
		const out = [
			'd\t/workspaces/app/.git\t\tref: refs/heads/main',
			'f\t/workspaces/app.worktrees/fix/.git\t/workspaces/app/.git/worktrees/fix\tref: refs/heads/fix/x',
			'f\t/workspaces/app.worktrees/rel/.git\t../../app/.git/worktrees/rel\t0123abcd',
			'f\t/workspaces/odd/.git\t/somewhere/else\t',
			'x\t/workspaces/nope/.git',
			'',
		].join('\n');
		assert.deepStrictEqual(parseFound(out), [
			{ folder: '/workspaces/app', main: null, branch: 'main' },
			{ folder: '/workspaces/app.worktrees/fix', main: '/workspaces/app', branch: 'fix/x' },
			{ folder: '/workspaces/app.worktrees/rel', main: '/workspaces/app', branch: 'detached' },
			{ folder: '/workspaces/odd', main: null, branch: null },
		]);
		assert.strictEqual(headBranch(undefined), null);
	});

	test('idleRepos: every checkout, a tree per repo (main heads, worktrees by name), in use marked', () => {
		const found = new Map<string, Found[]>([
			['devc-b', [{ folder: '/workspaces/z', main: null, branch: 'main' }]],
			['devc-a', [
				{ folder: '/workspaces/app.worktrees/b', main: '/workspaces/app', branch: 'b' },
				{ folder: '/workspaces/app', main: null, branch: 'main' },
				{ folder: '/workspaces/app.worktrees/a', main: '/workspaces/app', branch: null },
				{ folder: '/workspaces/lib', main: null, branch: 'dev' },
				{ folder: '/workspaces/tools/lib', main: null, branch: 'main' },
				{ folder: '/workspaces/gone.worktrees/w', main: '/srv/gone', branch: 'w' },
			]],
		]);
		const cards = buildCards([term('devc-a/t1', { cwd: '/workspaces/app' }), term('devc-a/t2', { cwd: '/workspaces/app.worktrees/b' })].map(toRow), new Map([
			[folderKey('devc-a', '/workspaces/app'), git('devc-a', '/workspaces/app')],
			[folderKey('devc-a', '/workspaces/app.worktrees/b'), git('devc-a', '/workspaces/app.worktrees/b')],
		]));
		const appKey = cards.find((c) => c.folder === '/workspaces/app')!.key;
		const bKey = cards.find((c) => c.folder === '/workspaces/app.worktrees/b')!.key;
		const counts = new Map([[folderKey('devc-a', '/workspaces/lib'), { ahead: 1, behind: 0, changes: 3 }]]);
		const idle = idleRepos(found, cards, undefined, counts);
		// Repos by name, then folder: two `lib`s stay apart; a repo whose main wasn't found has none.
		assert.deepStrictEqual(idle.map((v) => [v.machine, v.repos.map((r) => [r.repo, r.folder, r.main?.name ?? null, r.worktrees.map((w) => w.name)])]), [
			['devc-a', [
				['app', '/workspaces/app', 'app', ['a', 'b']],
				['gone', '/srv/gone', null, ['w']],
				['lib', '/workspaces/lib', 'lib', []],
				['lib', '/workspaces/tools/lib', 'lib', []],
			]],
			['devc-b', [['z', '/workspaces/z', 'z', []]]],
		]);
		const [app, , lib] = idle[0].repos;
		assert.deepStrictEqual(app.main, { name: 'app', folder: '/workspaces/app', sub: [{ text: 'main', kind: 'branch' }], card: appKey, git: null });
		assert.deepStrictEqual(app.worktrees, [
			{ name: 'a', folder: '/workspaces/app.worktrees/a', sub: [], card: null, git: null },
			{ name: 'b', folder: '/workspaces/app.worktrees/b', sub: [{ text: 'b', kind: 'branch' }], card: bKey, git: null },
		]);
		assert.deepStrictEqual(lib.main?.git, { ahead: 1, behind: 0, changes: 3 });
		assert.deepStrictEqual(idleRepos(found, cards, new Set(['devc-b'])).map((i) => i.machine), ['devc-b']);
		assert.ok(discoverable('devc-sbx-x') && !discoverable('vps'));
	});

	test('idleRepos: a machine with nothing under /workspaces lists /workspaces until a card is for it', () => {
		const found = new Map<string, Found[]>([['devc-sbx-new', []], ['devc-a', []]]);
		const cards = buildCards([term('devc-a/t1', { cwd: '/workspaces' })].map(toRow), new Map([[folderKey('devc-a', '/workspaces'), null]]));
		assert.deepStrictEqual(idleRepos(found, cards), [{ machine: 'devc-sbx-new', repos: [{
			repo: '/workspaces', folder: '/workspaces', workspaces: true, worktrees: [],
			main: { name: '/workspaces', folder: '/workspaces', sub: [], card: null, git: null },
		}] }]);
	});

	test('sessionFolders: this computer\'s folders with terminals, nested ones left out', () => {
		const rows = [
			term('t1', { cwd: '/Users/me/app' }),
			term('t2', { cwd: '/Users/me/app/sub' }),
			term('t3', { cwd: '/Users/me/app.worktrees/x' }),
			term('m/t1', { cwd: '/workspaces/z' }),
		].map(toRow);
		const cards = buildCards(rows, new Map([
			[folderKey(null, '/Users/me/app'), git(null, '/Users/me/app')],
			[folderKey(null, '/Users/me/app/sub'), null],
			[folderKey(null, '/Users/me/app.worktrees/x'), git(null, '/Users/me/app.worktrees/x')],
			[folderKey('m', '/workspaces/z'), git('m', '/workspaces/z')],
		]));
		assert.deepStrictEqual(sessionFolders(cards), ['/Users/me/app', '/Users/me/app.worktrees/x']);
		assert.strictEqual(tildePath('/Users/me/app', '/Users/me/'), '~/app');
		assert.strictEqual(tildePath('/Users/me', '/Users/me'), '~');
		assert.strictEqual(tildePath('/Users/meow', '/Users/me'), '/Users/meow');
	});
});
