import * as assert from 'node:assert';
import { applyHcEvent, HcClient, type HcChannelSink, HcError, type HcOpen, HcSubscription, type HcTerminal } from '../hc';

/** A fake `hc connect`: answers each request with `answer(method, params)`. */
function fake(answer: (method: string, params: unknown, sink: HcChannelSink) => unknown): { open: HcOpen; opened: () => number; sinks: HcChannelSink[] } {
	let count = 0;
	const sinks: HcChannelSink[] = [];
	const open: HcOpen = (sink) => {
		count++;
		sinks.push(sink);
		return {
			send: (line) => {
				const msg = JSON.parse(line);
				queueMicrotask(() => {
					try {
						const result = answer(msg.method, msg.params, sink);
						sink.line(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }));
					} catch (err) {
						const e = err as HcError;
						sink.line(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: e.message, data: { kind: e.kind } } }));
					}
				});
			},
			close: () => sink.end('closed'),
		};
	};
	return { open, opened: () => count, sinks };
}

const t = (address: string): HcTerminal => ({
	address, name: null, argv: [], cwd: '/', state: 'live', labels: {}, title: '', foreground: null, status: null, status_ms: null, turn: 0, created_ms: 0,
});

suite('hc', () => {
	test('client says hello once, then calls; errors carry their kind', async () => {
		const seen: string[] = [];
		const f = fake((method) => {
			seen.push(method);
			if (method === 'hello') {
				return { generation: 1 };
			}
			if (method === 'terminal.get') {
				throw new HcError('no such terminal', 'not_found');
			}
			return { ok: method };
		});
		const c = new HcClient(f.open);
		assert.deepStrictEqual(await c.call('terminal.list'), { ok: 'terminal.list' });
		assert.deepStrictEqual(await c.call('machine.list'), { ok: 'machine.list' });
		await assert.rejects(c.call('terminal.get', { terminal: 'x' }), (e: HcError) => e.kind === 'not_found');
		assert.deepStrictEqual(seen, ['hello', 'terminal.list', 'machine.list', 'terminal.get']);
		assert.strictEqual(f.opened(), 1);
	});

	test('client refuses another generation, and reconnects after the child ends', async () => {
		let gen = 2;
		const f = fake((method) => method === 'hello' ? { generation: gen } : {});
		const c = new HcClient(f.open);
		await assert.rejects(c.call('terminal.list'), (e: HcError) => e.kind === 'incompatible');
		gen = 1;
		assert.deepStrictEqual(await c.call('terminal.list'), {});
		assert.strictEqual(f.opened(), 2);
	});

	test('subscription: snapshot, then events', async () => {
		const f = fake((method) => method === 'hello' ? { generation: 1 } : { seq: 1, terminals: [t('t1')] });
		const states: string[][] = [];
		const sub = new HcSubscription(f.open, { changed: (m) => states.push([...m.keys()]), health: () => {} });
		await new Promise((r) => setTimeout(r, 10));
		f.sinks[0].line(JSON.stringify({ jsonrpc: '2.0', method: 'event', params: { seq: 2, type: 'created', terminal: 'm/t2', data: t('m/t2') } }));
		f.sinks[0].line(JSON.stringify({ jsonrpc: '2.0', method: 'event', params: { seq: 3, type: 'finished', terminal: 't1', data: {} } }));
		sub.dispose();
		assert.deepStrictEqual(states, [['t1'], ['t1', 'm/t2'], ['m/t2']]);
	});

	test('applyHcEvent merges fields, replaces foreground, keeps turn count only', () => {
		const m = new Map([['t1', t('t1')]]);
		applyHcEvent(m, { seq: 1, type: 'status', terminal: 't1', data: { status: { state: 'working', app: 'pi' }, status_ms: 9 } });
		assert.strictEqual(m.get('t1')!.status?.state, 'working');
		applyHcEvent(m, { seq: 2, type: 'foreground', terminal: 't1', data: { pid: 3, name: 'vim', argv: ['vim'], cwd: '/x' } });
		assert.strictEqual(m.get('t1')!.foreground?.cwd, '/x');
		applyHcEvent(m, { seq: 3, type: 'turn', terminal: 't1', data: { state: 'done', turn: 4 } });
		assert.strictEqual(m.get('t1')!.turn, 4);
		assert.strictEqual(m.get('t1')!.state, 'live');
		assert.strictEqual(applyHcEvent(m, { seq: 4, type: 'title', terminal: 'nope', data: {} }), undefined);
	});
});
