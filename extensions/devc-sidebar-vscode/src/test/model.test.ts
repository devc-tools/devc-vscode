import * as assert from 'node:assert';
import type { HcTerminal } from '../hc';
import { buildBoxes, buildCards, folderKey, type GitInfo, machineOf, relatedToWorkspace, toRow } from '../model';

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

	test('cards: one per [machine, top], Other terminals per machine, ranked by urgency', () => {
		const rows = [
			term('t1', { cwd: '/w/a' }),
			term('t2', { cwd: '/w/a/src', status: { state: 'working', app: 'pi' }, status_ms: 10 }),
			term('m/t1', { cwd: '/w/b', status: { state: 'blocked', app: 'claude-code' }, status_ms: 5 }),
			term('t5', { cwd: '/tmp' }),
			term('t6', { cwd: '/w/c' }),
		].map(toRow);
		const g = new Map<string, GitInfo | null>([
			[folderKey(null, '/w/a'), git(null, '/w/a')],
			[folderKey(null, '/w/a/src'), git(null, '/w/a')],
			[folderKey('m', '/w/b'), git('m', '/w/b')],
			[folderKey(null, '/tmp'), null],
			[folderKey(null, '/w/c'), git(null, '/w/c', { changes: 2 })],
		]);
		const cards = buildCards(rows, g);
		assert.deepStrictEqual(cards.map((c) => c.name), ['b', 'a', 'c', 'Other terminals']);
		assert.deepStrictEqual(cards.map((c) => c.rank), [0, 2, 4, 5]);
		assert.deepStrictEqual(cards[1].rows.map((r) => r.address), ['t2', 't1']);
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
		assert.strictEqual(byRepo[0].cards[1].sub, 'a · feature');
		const list = buildBoxes(cards, 'none');
		assert.strictEqual(list.length, 1);
		assert.strictEqual(list[0].cards.find((c) => c.name === 'b')?.sub, 'main · m');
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
			['sbx', 'app'], ['box', 'app'], [null, 'fix'], [null, 'Other terminals'], [null, 'app'],
		]);
		const other = related.find((c) => !c.git);
		assert.deepStrictEqual(other?.rows.map((r) => r.address), ['t2']);
	});
});
