import * as assert from 'node:assert';
import { claudeDirPrefix, parseSessions, resumeLine, sessionTitle, sessionsArgv, UNTITLED } from '../sessions';

const U1 = '11111111-1111-4111-8111-111111111111';
const U2 = '22222222-2222-4222-8222-222222222222';
const U3 = '33333333-3333-4333-8333-333333333333';
const U4 = '44444444-4444-4444-8444-444444444444';
const P = '/home/vscode/.claude/projects';

suite('sessions', () => {
	test('claudeDirPrefix and sessionsArgv: the start folder as Claude names its sessions folder', () => {
		assert.strictEqual(claudeDirPrefix('/workspaces/iris.worktrees/a_b'), '-workspaces-iris-worktrees-a-b');
		assert.deepStrictEqual(sessionsArgv('/workspaces/app/').slice(3), ['sh', '-workspaces-app']);
	});

	test('parseSessions: in the folder or below, newest first, titled, running marked, the rest dropped', () => {
		const out = [
			`S 1000 ${P}/-workspaces-app/${U1}.jsonl`,
			'C "cwd":"/workspaces/app"',
			'T "lastPrompt":"fix the build\\nplease"',
			'T "aiTitle":"Build fix"',
			'L "timestamp":"2026-12-01T10:00:00.000Z"',
			`S 3000 ${P}/-workspaces-app-sub/${U2}.jsonl`,
			'C "cwd":"/workspaces/app/sub"',
			// A sibling sharing the prefix (a worktree): not this folder's.
			`S 4000 ${P}/-workspaces-app-worktrees-x/${U3}.jsonl`,
			'C "cwd":"/workspaces/app.worktrees/x"',
			// No uuid, no cwd, a malformed head: dropped.
			`S 5000 ${P}/-workspaces-app/notes.jsonl`,
			'C "cwd":"/workspaces/app"',
			`S 5000 ${P}/-workspaces-app/${U4}.jsonl`,
			'S bad',
			'C "cwd":"/workspaces/app"',
			`R ${U2} t7`,
			`M ${U1} /usr/bin/claude HOME=/x HC_TERMINAL_ID=t9`,
			'R not-a-uuid t1',
		].join('\n');
		const list = parseSessions(out, '/workspaces/app');
		assert.deepStrictEqual(list, [
			{ id: U1, title: 'Build fix', cwd: '/workspaces/app', updated: Date.parse('2026-12-01T10:00:00.000Z'), terminal: 't9' },
			{ id: U2, title: UNTITLED, cwd: '/workspaces/app/sub', updated: 3000_000, terminal: 't7' },
		]);
		assert.strictEqual(parseSessions(out, '/workspaces/app', 1).length, 1);
	});

	test('sessionTitle and resumeLine', () => {
		assert.strictEqual(sessionTitle('\n  first  \nsecond'), 'first');
		assert.strictEqual(sessionTitle('x'.repeat(100)).length, 80);
		assert.strictEqual(resumeLine(U1), `exec claude --resume ${U1}`);
		assert.throws(() => resumeLine('1; rm -rf /'));
	});
});
