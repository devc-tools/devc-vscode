import * as assert from 'node:assert';
import { HcError } from '../hc';
import { failureOf, FsFailure, HcFiles, MAX_BYTES, parseList, parseStat } from '../hcFiles';
import { localPathOf, type Sandbox } from '../model';

const b64 = (s: string | Buffer): string => Buffer.from(s).toString('base64');

/** A fake herdr-core: records calls and answers with `answer`. */
function fake(answer: (method: string, params: Record<string, unknown>) => unknown) {
	const calls: { method: string; params: Record<string, unknown> }[] = [];
	const files = new HcFiles(async <T>(method: string, params: object): Promise<T> => {
		calls.push({ method, params: params as Record<string, unknown> });
		return answer(method, params as Record<string, unknown>) as T;
	});
	return { files, calls };
}

const exec = (stdout: string | Buffer, code = 0, stderr = '', extra: object = {}) =>
	({ code, stdout: b64(stdout), stderr: b64(stderr), timed_out: false, truncated: false, ...extra });

suite('hcFiles', () => {
	test('parseStat: GNU and BSD type words, links, folders have no size', () => {
		assert.deepStrictEqual(parseStat('0|regular file|12|1700000000\n'), { type: 'file', link: false, size: 12, mtime: 1700000000000 });
		assert.deepStrictEqual(parseStat('0|regular empty file|0|5'), { type: 'file', link: false, size: 0, mtime: 5000 });
		assert.deepStrictEqual(parseStat('1|Directory|4096|5'), { type: 'dir', link: true, size: 0, mtime: 5000 });
		assert.deepStrictEqual(parseStat('0|Regular File|3|5').type, 'file');
		assert.deepStrictEqual(parseStat('0|fifo|0|5').type, 'other');
		assert.throws(() => parseStat('nope'), FsFailure);
	});

	test('parseList: types, links, names with spaces and newlines', () => {
		assert.deepStrictEqual(parseList('d/src\0f/a b.txt\0lf/link\0ld/dlink\0lo/broken\0o/fifo\0f/x\ny\0'), [
			['src', { type: 'dir', link: false }],
			['a b.txt', { type: 'file', link: false }],
			['link', { type: 'file', link: true }],
			['dlink', { type: 'dir', link: true }],
			['broken', { type: 'other', link: true }],
			['fifo', { type: 'other', link: false }],
			['x\ny', { type: 'file', link: false }],
		]);
		assert.deepStrictEqual(parseList(''), []);
	});

	test('failureOf: stderr as the error it means', () => {
		assert.strictEqual(failureOf("cat: /x: No such file or directory").kind, 'not_found');
		assert.strictEqual(failureOf('mkdir: cannot create directory ‘/a’: File exists').kind, 'exists');
		assert.strictEqual(failureOf('rm: /a: Permission denied').kind, 'no_permission');
		assert.strictEqual(failureOf('cat: /a: Is a directory').kind, 'is_dir');
		assert.strictEqual(failureOf('cd: /a: Not a directory').kind, 'not_dir');
		assert.strictEqual(failureOf('something else').kind, 'other');
	});

	test('stat, list and read run on the machine; the path travels as an argument', async () => {
		const { files, calls } = fake((_m, p) => {
			const argv = p.argv as string[];
			return argv[0] === 'cat' ? exec(Buffer.from([0, 255, 10])) : argv[2].startsWith('l=0') ? exec('0|directory|0|7') : exec('f/a\0');
		});
		assert.deepStrictEqual(await files.stat('box', "/w/it's here"), { type: 'dir', link: false, size: 0, mtime: 7000 });
		assert.deepStrictEqual(await files.list('box', '/w'), [['a', { type: 'file', link: false }]]);
		assert.deepStrictEqual([...await files.read('box', '/w/bin')], [0, 255, 10]);
		assert.deepStrictEqual(calls[0].params.argv, ['sh', '-c', (calls[0].params.argv as string[])[2], 'sh', "/w/it's here"]);
		assert.strictEqual(calls[0].params.on, 'box');
		assert.deepStrictEqual(calls[2].params.argv, ['cat', '--', '/w/bin']);
	});

	test('a failed command throws its meaning; cut output and timeouts throw', async () => {
		await assert.rejects(fake(() => exec('', 1, 'cat: /x: No such file or directory')).files.read('m', '/x'), (e: FsFailure) => e.kind === 'not_found');
		await assert.rejects(fake(() => exec('abc', 0, '', { truncated: true })).files.read('m', '/x'), (e: FsFailure) => e.kind === 'too_large');
		await assert.rejects(fake(() => exec('', null as unknown as number, '', { timed_out: true })).files.read('m', '/x'), (e: FsFailure) => e.kind === 'unavailable');
	});

	test('herdr-core failures: a machine it cannot reach is unavailable', async () => {
		const { files } = fake(() => { throw new HcError('no such machine', 'machine_unknown'); });
		await assert.rejects(files.stat('gone', '/'), (e: FsFailure) => e.kind === 'unavailable');
	});

	test('write: file.write with base64 data; over 8 MB is refused before sending', async () => {
		const { files, calls } = fake(() => ({ path: '/w/a', bytes: 3 }));
		await files.write('box', '/w/a', Buffer.from('hi\n'));
		assert.deepStrictEqual(calls[0], { method: 'file.write', params: { path: '/w/a', data: b64('hi\n'), on: 'box' } });
		await assert.rejects(files.write('box', '/w/big', new Uint8Array(MAX_BYTES + 1)), (e: FsFailure) => e.kind === 'too_large');
		assert.strictEqual(calls.length, 1);
	});

	test('remove: recursive is rm -rf; otherwise rmdir for a folder', async () => {
		const { files, calls } = fake(() => exec(''));
		await files.remove(null, '/w/a', true);
		await files.remove(null, '/w/b', false);
		assert.deepStrictEqual(calls[0].params.argv, ['rm', '-rf', '--', '/w/a']);
		assert.strictEqual((calls[1].params.argv as string[])[4], '/w/b');
		assert.strictEqual(calls[0].params.on, undefined);
	});

	test('localPathOf: this computer as is; a sandbox under its mount; others none', () => {
		const sbx: Sandbox[] = [
			{ name: 'v', home: '/u/v', folder: '/u/v/mount', mode: 'volume' },
			{ name: 'h', home: '/u/h', folder: '/u/h/mount/', mode: 'host' },
			{ name: 'old', home: '/u/o', folder: '/u/o/mount', mode: null },
		];
		assert.strictEqual(localPathOf(null, '/a/b', sbx), '/a/b');
		assert.strictEqual(localPathOf('devc-sbx-v', '/host/repo', sbx), '/u/v/mount/repo');
		assert.strictEqual(localPathOf('devc-sbx-v', '/host', sbx), '/u/v/mount');
		assert.strictEqual(localPathOf('devc-sbx-v', '/workspaces/repo', sbx), null);
		assert.strictEqual(localPathOf('devc-sbx-h', '/workspaces/repo/', sbx), '/u/h/mount/repo');
		assert.strictEqual(localPathOf('devc-sbx-h', '/workspacesX', sbx), null);
		assert.strictEqual(localPathOf('devc-sbx-old', '/workspaces/r', sbx), null);
		assert.strictEqual(localPathOf('vps', '/workspaces/r', sbx), null);
	});

});
