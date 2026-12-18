// herdr-core (`hc`) over `hc connect`: the API on the child's stdin/stdout, plain JSON-RPC 2.0, one
// message per line. Using `hc connect` instead of the socket leaves finding the socket (it differs
// between the Mac and Linux) to hc itself. Two kinds of connection:
//
// - HcClient: calls, matched by id; the child is started on the first call and again after it ends.
// - HcSubscription: `events.subscribe {}`, after which the child carries only `event`
//   notifications. It keeps a map of terminals, restarted with backoff when the child ends.
//
// The event reducer is ported from devc-tools/devc-core/hc.ts (`applyHcEvent`) at cb749ab;
// maintained separately. No `vscode` import.

import { spawn } from 'node:child_process';

/** herdr-core's Terminal record, as far as this extension reads it; other fields kept as received. */
export interface HcTerminal {
	/** `t7` or `machine/t7`, as the connected core sees it. */
	address: string;
	name: string | null;
	argv: string[];
	/** The start folder. */
	cwd: string;
	state: 'live' | 'finished';
	labels: Record<string, string>;
	title: string;
	foreground: { pid: number; name: string; argv: string[]; cwd: string } | null;
	status: HcStatus | null;
	status_ms: number | null;
	turn: number;
	created_ms: number;
	[other: string]: unknown;
}

/** One OSC 7501 record. Words are the program's own. */
export interface HcStatus {
	/** idle | working | done | blocked | error | … */
	state: string;
	app?: string;
	kind?: string | null;
	msg?: string;
}

export interface HcEvent {
	seq: number;
	type: string;
	terminal?: string;
	machine?: string;
	data: Record<string, unknown> | null;
}

export interface HcMachine {
	name: string;
	target: string;
	/** connecting | connected | needs_login | needs_update | unreachable | blocked | … */
	state?: string;
	why?: string | null;
	[other: string]: unknown;
}

export interface HcExecResult {
	code: number | null;
	/** base64 */
	stdout: string;
	/** base64 */
	stderr: string;
	timed_out: boolean;
}

/** A failed call: herdr-core's `data.kind`, or `lost` (the child ended under the call) / `incompatible`. */
export class HcError extends Error {
	constructor(message: string, readonly kind: string, readonly hint?: string) {
		super(message);
		this.name = 'HcError';
	}
}

export const HC_GENERATION = 1;

/** A running `hc connect`, as the clients see it; tests give their own. */
export interface HcChannel {
	send(line: string): void;
	close(): void;
}
export interface HcChannelSink {
	line(text: string): void;
	/** The child ended; `why` is its stderr's last line or the spawn error. */
	end(why: string): void;
}
export type HcOpen = (sink: HcChannelSink) => HcChannel;

/** Opens `hc connect` with `hcPath`. */
export function openHcConnect(hcPath: string): HcOpen {
	return (sink) => {
		const child = spawn(hcPath, ['connect'], { stdio: ['pipe', 'pipe', 'pipe'] });
		let buffered = '';
		let stderr = '';
		let ended = false;
		const end = (why: string) => {
			if (!ended) {
				ended = true;
				sink.end(why);
			}
		};
		child.stdout.setEncoding('utf8');
		child.stdout.on('data', (chunk: string) => {
			buffered += chunk;
			let nl: number;
			while ((nl = buffered.indexOf('\n')) >= 0) {
				const line = buffered.slice(0, nl);
				buffered = buffered.slice(nl + 1);
				if (line.trim()) {
					sink.line(line);
				}
			}
		});
		child.stderr.setEncoding('utf8');
		child.stderr.on('data', (chunk: string) => {
			stderr = (stderr + chunk).slice(-2000);
		});
		child.on('error', (err) => end(`cannot run ${hcPath}: ${err.message}`));
		child.on('close', (code) => {
			const last = stderr.trim().split('\n').pop();
			end(last || `${hcPath} connect ended (${code ?? 'signal'})`);
		});
		child.stdin.on('error', () => { /* reported by close */ });
		return {
			send: (line) => {
				if (!ended) {
					child.stdin.write(line + '\n');
				}
			},
			close: () => {
				ended = true;
				child.kill();
			},
		};
	};
}

/** Why a `hello` reply can't be used, or null. */
export function helloProblem(result: unknown): string | null {
	const r = result as { generation?: unknown } | null;
	if (!r || typeof r !== 'object') {
		return 'herdr-core answered hello with nothing';
	}
	if (r.generation !== HC_GENERATION) {
		return `herdr-core speaks protocol generation ${String(r.generation)}; this extension needs ${HC_GENERATION}`;
	}
	return null;
}

interface Pending {
	resolve(value: unknown): void;
	reject(err: Error): void;
}

/**
 * One JSON-RPC conversation over a channel: ids, pending calls, notifications. The channel is
 * opened on construction; `ended` settles when it ends, after every pending call is rejected.
 */
class Conversation {
	private nextId = 1;
	private readonly pending = new Map<number, Pending>();
	private readonly channel: HcChannel;
	private done = false;
	readonly ended: Promise<string>;

	constructor(open: HcOpen, onNotification: (method: string, params: unknown) => void) {
		let settle!: (why: string) => void;
		this.ended = new Promise((resolve) => { settle = resolve; });
		this.channel = open({
			line: (text) => {
				let msg: { id?: number; method?: string; params?: unknown; result?: unknown; error?: { message?: string; data?: { kind?: string; hint?: string } } };
				try {
					msg = JSON.parse(text);
				} catch {
					return;
				}
				if (typeof msg.id === 'number' && this.pending.has(msg.id)) {
					const p = this.pending.get(msg.id)!;
					this.pending.delete(msg.id);
					if (msg.error) {
						p.reject(new HcError(msg.error.message ?? 'herdr-core error', msg.error.data?.kind ?? 'error', msg.error.data?.hint));
					} else {
						p.resolve(msg.result);
					}
				} else if (typeof msg.method === 'string') {
					onNotification(msg.method, msg.params);
				}
			},
			end: (why) => {
				this.done = true;
				for (const p of this.pending.values()) {
					p.reject(new HcError(why, 'lost'));
				}
				this.pending.clear();
				settle(why);
			},
		});
	}

	get open(): boolean {
		return !this.done;
	}

	call<T>(method: string, params: object = {}): Promise<T> {
		if (this.done) {
			return Promise.reject(new HcError('herdr-core connection ended', 'lost'));
		}
		const id = this.nextId++;
		return new Promise<T>((resolve, reject) => {
			this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
			this.channel.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
		});
	}

	close(): void {
		this.channel.close();
	}
}

/** Calls on one `hc connect`, started (with `hello`) on the first call and again after it ends. */
export class HcClient {
	private conv: Conversation | null = null;
	private ready: Promise<void> | null = null;

	constructor(private readonly open: HcOpen) {}

	async call<T>(method: string, params: object = {}): Promise<T> {
		if (!this.conv?.open) {
			this.conv = new Conversation(this.open, () => { /* calls only */ });
			const conv = this.conv;
			this.ready = conv.call('hello', { generation: HC_GENERATION }).then((r) => {
				const problem = helloProblem(r);
				if (problem) {
					conv.close();
					throw new HcError(problem, 'incompatible');
				}
			});
		}
		await this.ready;
		return this.conv.call<T>(method, params);
	}

	close(): void {
		this.conv?.close();
		this.conv = null;
	}
}

/**
 * A few HcClients, each running one call at a time; more calls wait for whichever is free first.
 * One connection runs its calls in turn, so a big repo's 2 s `git status` queued on it would hold
 * up every call behind it; here it holds up only its own connection.
 */
export class HcPool {
	private readonly free: HcClient[];
	private readonly all: HcClient[];
	private readonly waiting: ((c: HcClient) => void)[] = [];

	constructor(open: () => HcOpen, size: number) {
		this.all = Array.from({ length: size }, () => new HcClient(open()));
		this.free = [...this.all];
	}

	async call<T>(method: string, params: object = {}): Promise<T> {
		const client = this.free.pop() ?? await new Promise<HcClient>((resolve) => this.waiting.push(resolve));
		try {
			return await client.call<T>(method, params);
		} finally {
			const next = this.waiting.shift();
			if (next) {
				next(client);
			} else {
				this.free.push(client);
			}
		}
	}

	close(): void {
		for (const c of this.all) {
			c.close();
		}
	}
}

export interface SubscriptionHandlers {
	/** The terminal map changed (a snapshot or an event). */
	changed(terminals: ReadonlyMap<string, HcTerminal>): void;
	/** The subscription is down (`why`) or back up (null). */
	health(why: string | null): void;
}

/**
 * Every live terminal, kept current from `events.subscribe {}`. Restarts the child after it ends
 * (1 s, doubling to 30 s); a `missed` event takes a fresh snapshot by restarting.
 */
export class HcSubscription {
	private readonly terminals = new Map<string, HcTerminal>();
	private conv: Conversation | null = null;
	private stopped = false;
	private delay = 1000;
	private timer: ReturnType<typeof setTimeout> | undefined;

	constructor(private readonly open: HcOpen, private readonly handlers: SubscriptionHandlers) {
		this.start();
	}

	/** Drops the connection and takes a fresh snapshot now. */
	restart(): void {
		clearTimeout(this.timer);
		this.conv?.close();
		this.conv = null;
		this.start();
	}

	dispose(): void {
		this.stopped = true;
		clearTimeout(this.timer);
		this.conv?.close();
	}

	private start(): void {
		if (this.stopped) {
			return;
		}
		const conv = new Conversation(this.open, (method, params) => {
			if (conv !== this.conv || method !== 'event') {
				return;
			}
			const ev = params as HcEvent;
			if (ev.type === 'missed') {
				this.restart();
				return;
			}
			if (applyHcEvent(this.terminals, ev) !== undefined) {
				this.handlers.changed(this.terminals);
			}
		});
		this.conv = conv;
		void conv.ended.then((why) => {
			if (conv !== this.conv || this.stopped) {
				return;
			}
			this.conv = null;
			this.handlers.health(why);
			this.timer = setTimeout(() => this.start(), this.delay);
			this.delay = Math.min(this.delay * 2, 30000);
		});
		void (async () => {
			try {
				const hello = await conv.call('hello', { generation: HC_GENERATION });
				const problem = helloProblem(hello);
				if (problem) {
					throw new HcError(problem, 'incompatible');
				}
				const snap = await conv.call<{ terminals?: HcTerminal[] }>('events.subscribe', {});
				if (conv !== this.conv) {
					return;
				}
				this.terminals.clear();
				for (const t of snap.terminals ?? []) {
					this.terminals.set(t.address, t);
				}
				this.delay = 1000;
				this.handlers.health(null);
				this.handlers.changed(this.terminals);
			} catch (err) {
				if (conv === this.conv) {
					this.handlers.health(err instanceof Error ? err.message : String(err));
					conv.close();
				}
			}
		})();
	}
}

/**
 * Applies one event to `terminals` (keyed by address): `created`/`restarted` carry the whole
 * record; `removed` and `finished` drop it (only live terminals are shown); `foreground` replaces
 * the foreground; `turn` takes only its count; everything else merges its fields; `doc` is ignored.
 *
 * Returns the changed record, null for a removal, undefined when nothing changed.
 */
export function applyHcEvent(terminals: Map<string, HcTerminal>, ev: HcEvent): HcTerminal | null | undefined {
	const address = ev.terminal;
	if (typeof address !== 'string' || ev.type === 'doc') {
		return undefined;
	}
	const data = ev.data ?? {};
	if (ev.type === 'removed' || ev.type === 'finished') {
		return terminals.delete(address) ? null : undefined;
	}
	if ((ev.type === 'created' || ev.type === 'restarted') && typeof data.address === 'string') {
		const rec = { ...data, address } as HcTerminal;
		terminals.set(address, rec);
		return rec;
	}
	const old = terminals.get(address);
	if (old === undefined) {
		return undefined;
	}
	let rec: HcTerminal;
	if (ev.type === 'foreground') {
		rec = { ...old, foreground: typeof data.pid === 'number' ? data as HcTerminal['foreground'] : null };
	} else if (ev.type === 'turn') {
		rec = typeof data.turn === 'number' ? { ...old, turn: data.turn } : old;
	} else {
		rec = { ...old, ...data } as HcTerminal;
	}
	terminals.set(address, rec);
	return rec;
}

/** `machine.exec`'s output as text. */
export function decodeExec(r: HcExecResult): { code: number | null; stdout: string; stderr: string } {
	return {
		code: r.code,
		stdout: Buffer.from(r.stdout ?? '', 'base64').toString('utf8'),
		stderr: Buffer.from(r.stderr ?? '', 'base64').toString('utf8'),
	};
}
