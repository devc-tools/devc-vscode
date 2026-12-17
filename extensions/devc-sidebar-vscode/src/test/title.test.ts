import * as assert from 'node:assert';
import type { Card, GitInfo } from '../model';
import { applyTitle, cardAt, expandTitle, rowTitle, TITLE_ORIGINAL_KEY, TITLE_WRITTEN_KEY, type TitleStore } from '../title';

function git(top: string, extra: Partial<GitInfo> = {}): GitInfo {
	return {
		repoKey: top, name: top.split('/').pop()!, top, common: `${top}/.git`, linked: false,
		branch: 'main', ahead: 0, behind: 0, changes: 0, remotes: [], ...extra,
	};
}

function card(machine: string | null, folder: string, g: GitInfo | null = git(folder)): Card {
	return { key: JSON.stringify([machine, folder]), machine, name: folder.split('/').pop()!, folder, git: g, rows: [], rank: 0, changed: 0 };
}

function memory(current?: string): TitleStore & { value: string | undefined } {
	const state = new Map<string, unknown>();
	const io = {
		value: current,
		current: () => io.value,
		write: async (v: string | undefined) => {
			io.value = v;
		},
		state: {
			get: <T>(k: string) => state.get(k) as T | undefined,
			update: async (k: string, v: unknown) => {
				state.set(k, v);
			},
		},
	};
	return io;
}

suite('title', () => {
	test('expandTitle: card values, VS Code variables left, $ made safe', () => {
		const wt = card('devc-a', '/workspaces/app.worktrees/fix', git('/workspaces/app.worktrees/fix', { name: 'app', branch: 'fix$1', linked: true }));
		assert.strictEqual(expandTitle('${branch}${separator}${project} · ${folder} @ ${machine} ${rootNameShort}', wt),
			'fix＄1${separator}app · fix @ devc-a ${rootNameShort}');
		assert.strictEqual(expandTitle(' ${branch} ${machine} ', card(null, '/tmp/x', null)), 'x');
		assert.strictEqual(expandTitle('${branch}|${title}', card(null, '/w/a', git('/w/a', { branch: 'detached' })), 'Fixing'), 'a|Fixing');
	});

	test('rowTitle: empty when it repeats the folder, program or address', () => {
		const c = card(null, '/w/app');
		assert.strictEqual(rowTitle({ label: 'app', program: 'zsh', address: 't1' }, c), '');
		assert.strictEqual(rowTitle({ label: 'zsh', program: 'zsh', address: 't1' }, c), '');
		assert.strictEqual(rowTitle({ label: 't1', program: null, address: 't1' }, c), '');
		assert.strictEqual(rowTitle({ label: ' Writing tests ', program: 'claude', address: 't1' }, c), 'Writing tests');
	});

	test('cardAt: deepest folder on the machine; a sandbox folder mounted here maps into it', () => {
		const cards = [card(null, '/w/app'), card(null, '/w/app/pkg'), card('devc-sbx-s', '/workspaces/lib'), card('m', '/w/app')];
		assert.strictEqual(cardAt(cards, null, '/w/app/pkg/a.ts')?.folder, '/w/app/pkg');
		assert.strictEqual(cardAt(cards, null, '/w/apple/a.ts'), undefined);
		assert.strictEqual(cardAt(cards, 'm', '/w/app/x')?.machine, 'm');
		const sandboxes = [{ name: 's', home: '/Users/me/s', folder: '/Users/me/s/mount', mode: 'host' as const }];
		assert.strictEqual(cardAt(cards, null, '/Users/me/s/mount/lib/a.ts', sandboxes)?.key, JSON.stringify(['devc-sbx-s', '/workspaces/lib']));
	});

	test('applyTitle: writes, restores the original, keeps one set by hand', async () => {
		const io = memory('mine');
		await applyTitle('a', io);
		assert.strictEqual(io.value, 'a');
		assert.deepStrictEqual(io.state.get(TITLE_ORIGINAL_KEY), { value: 'mine' });
		await applyTitle('', io);
		assert.strictEqual(io.value, 'mine');
		assert.strictEqual(io.state.get(TITLE_WRITTEN_KEY), undefined);
		await applyTitle('b', io);
		io.value = 'by hand';
		await applyTitle('', io);
		assert.strictEqual(io.value, 'by hand');
	});
});
