// What the Repos view shows, kept current: every live terminal (HcSubscription), each folder's git
// (read through `machine.exec` when first seen, then at most every 20 s while the view is visible,
// six at a time) and which machines are away (`machine.list` every 5 s while visible). No `vscode`
// import, so a script can drive it against a live herdr-core.

import { decodeExec, type HcClient, type HcExecResult, type HcMachine, type HcOpen, HcSubscription, type HcTerminal } from './hc';
import { readGit, type Exec } from './git';
import { buildCards, discoverable, DISCOVER_SCRIPT, folderKey, type Found, parseFound, parseSandboxes, relatedToWorkspace, type Card, type GitInfo, type Row, type Sandbox, sandboxMachine, toRow, workspaceSandboxMachines } from './model';

const RECHECK_MS = 20000;
const AT_ONCE = 6;
const MACHINES_MS = 5000;
/** How often a machine's /workspaces is searched again for checkouts (Not in use). */
const DISCOVER_MS = 5 * 60 * 1000;

export interface StoreHandlers {
	/** Cards or machines changed. */
	changed(): void;
	/** herdr-core is unreachable (`why`) or back (null). */
	health(why: string | null): void;
}

export class Store {
	private readonly sub: HcSubscription;
	private terminals: HcTerminal[] = [];
	/** This window's workspace folders (paths on this computer). */
	private workspace: string[] = [];
	private readonly git = new Map<string, GitInfo | null>();
	/** devc-sbx's sandboxes on this computer, stopped ones too (their homes and machine names stay). */
	private sandboxes: Sandbox[] = [];
	private readingSandboxes = false;
	private readonly checked = new Map<string, number>();
	private reading = false;
	private visible = true;
	private machineTimer: ReturnType<typeof setInterval> | undefined;
	private gitTimer: ReturnType<typeof setInterval> | undefined;
	/** machine name → why it's away */
	away: Record<string, string> = {};
	/** Checkouts under each devc machine's /workspaces, as last found. */
	readonly found = new Map<string, Found[]>();
	private readonly foundAt = new Map<string, number>();
	private readonly finding = new Set<string>();
	/** Every machine herdr-core has added, from the last `machine.list`. */
	private machineNames: string[] = [];
	private settleMachines!: () => void;
	/** Settles after the first `machine.list` answers (or fails). */
	readonly machinesKnown = new Promise<void>((resolve) => { this.settleMachines = resolve; });

	constructor(private readonly client: HcClient, open: HcOpen, private readonly handlers: StoreHandlers) {
		this.sub = new HcSubscription(open, {
			changed: (map) => {
				this.terminals = [...map.values()].filter((t) => t.state !== 'finished');
				// A sandbox made since the last read: its machine has terminals before we know its home.
				const known = new Set(this.sandboxes.map((s) => sandboxMachine(s.name)));
				if (this.rows().some((r) => r.machine?.startsWith('devc-sbx-') && !known.has(r.machine))) {
					void this.readSandboxes();
				}
				this.handlers.changed();
				this.readDue();
			},
			health: (why) => this.handlers.health(why),
		});
		this.setVisible(true);
	}

	readonly exec: Exec = async (argv, cwd, machine, timeout) => {
		const r = await this.client.call<HcExecResult>('machine.exec', { argv, cwd, timeout, ...(machine ? { on: machine } : {}) });
		return decodeExec(r);
	};

	rows(): Row[] {
		return this.terminals.map(toRow);
	}

	/** Every terminal's card, and an empty one for each workspace repo without a terminal. */
	cards(): Card[] {
		return buildCards(this.rows(), this.git, this.workspace);
	}

	/** The cards related to this window's workspace folders. */
	workspaceCards(): Card[] {
		return relatedToWorkspace(this.cards(), this.workspace, this.git, this.workspaceMachines());
	}

	/** The machines of this window's workspace's sandboxes. */
	workspaceMachines(): Set<string> {
		return workspaceSandboxMachines(this.workspace, this.sandboxes);
	}

	/** devc-sbx's sandboxes on this computer, as last read. */
	get sandboxList(): readonly Sandbox[] {
		return this.sandboxes;
	}

	/** A machine herdr-core has added, by its name in any case (URI authorities are lowercased). */
	machineNamed(name: string): string | undefined {
		const lower = name.toLowerCase();
		return [...this.machineNames, ...this.rows().map((r) => r.machine ?? '')].find((m) => m && m.toLowerCase() === lower);
	}

	get workspaceFolders(): readonly string[] {
		return this.workspace;
	}

	/** Workspace folders are read like terminal folders, on this computer. */
	setWorkspaceFolders(paths: readonly string[]): void {
		this.workspace = [...new Set(paths)];
		this.handlers.changed();
		this.readDue();
		void this.readSandboxes();
	}

	/** Polls only while the view shows. */
	setVisible(visible: boolean): void {
		this.visible = visible;
		clearInterval(this.machineTimer);
		clearInterval(this.gitTimer);
		if (visible) {
			void this.readMachines();
			this.readDue();
			this.machineTimer = setInterval(() => void this.readMachines(), MACHINES_MS);
			this.gitTimer = setInterval(() => this.readDue(), RECHECK_MS / 4);
		}
	}

	/** A fresh snapshot, and every folder's git read again. */
	refresh(): void {
		this.checked.clear();
		this.foundAt.clear();
		this.sub.restart();
		void this.readMachines();
		void this.readSandboxes();
	}

	dispose(): void {
		clearInterval(this.machineTimer);
		clearInterval(this.gitTimer);
		this.sub.dispose();
	}

	private async readMachines(): Promise<void> {
		try {
			const r = await this.client.call<{ machines?: HcMachine[] }>('machine.list', {});
			this.machineNames = (r.machines ?? []).map((m) => m.name);
			for (const name of [...this.found.keys()]) {
				if (!this.machineNames.includes(name)) {
					this.found.delete(name);
					this.handlers.changed();
				}
			}
			for (const m of r.machines ?? []) {
				if (m.state === 'connected' && discoverable(m.name) && Date.now() - (this.foundAt.get(m.name) ?? 0) > DISCOVER_MS) {
					void this.discover(m.name);
				}
			}
			const away: Record<string, string> = {};
			for (const m of r.machines ?? []) {
				if (m.state && m.state !== 'connected' && m.state !== 'connecting') {
					away[m.name] = m.why || m.state;
				}
			}
			if (JSON.stringify(away) !== JSON.stringify(this.away)) {
				this.away = away;
				this.handlers.changed();
			}
		} catch {
			// The subscription reports herdr-core being down.
		} finally {
			this.settleMachines();
		}
	}

	/** Searches a machine's /workspaces for checkouts; a failure keeps the last answer. */
	private async discover(machine: string): Promise<void> {
		if (this.finding.has(machine)) {
			return;
		}
		this.finding.add(machine);
		this.foundAt.set(machine, Date.now());
		try {
			const r = await this.exec(['sh', '-c', DISCOVER_SCRIPT], '/', machine, 60);
			if (r.code !== 0) {
				return;
			}
			const found = parseFound(r.stdout);
			if (JSON.stringify(found) !== JSON.stringify(this.found.get(machine))) {
				this.found.set(machine, found);
				this.handlers.changed();
			}
		} catch {
			// Unreachable now: tried again in 30 s (or on Refresh).
			this.foundAt.set(machine, Date.now() - DISCOVER_MS + 30000);
		} finally {
			this.finding.delete(machine);
		}
	}

	/** `devc-sbx ls --json` on this computer; no devc-sbx (or a failure) keeps the last list. */
	private async readSandboxes(): Promise<void> {
		if (this.readingSandboxes) {
			return;
		}
		this.readingSandboxes = true;
		try {
			const r = await this.exec(['devc-sbx', 'ls', '--json'], '/', null, 15);
			if (r.code !== 0) {
				return;
			}
			const sandboxes = parseSandboxes(r.stdout);
			if (JSON.stringify(sandboxes) !== JSON.stringify(this.sandboxes)) {
				this.sandboxes = sandboxes;
				this.handlers.changed();
			}
		} catch {
			// herdr-core down: the subscription reports it.
		} finally {
			this.readingSandboxes = false;
		}
	}

	/** Reads new folders at once and known ones every RECHECK_MS, AT_ONCE at a time. */
	readDue(): void {
		if (this.reading || !this.visible) {
			return;
		}
		const now = Date.now();
		const due = new Map<string, { folder: string; machine: string | null }>();
		const folders = [...this.rows(), ...this.workspace.map((folder) => ({ folder, machine: null }))];
		for (const r of folders) {
			const key = folderKey(r.machine, r.folder);
			if (r.folder && !due.has(key) && !(r.machine && this.away[r.machine])
				&& (!this.git.has(key) || now - (this.checked.get(key) ?? 0) > RECHECK_MS)) {
				due.set(key, { folder: r.folder, machine: r.machine });
			}
		}
		if (due.size === 0) {
			return;
		}
		this.reading = true;
		void (async () => {
			try {
				const list = [...due.entries()];
				for (let i = 0; i < list.length; i += AT_ONCE) {
					let changed = false;
					await Promise.all(list.slice(i, i + AT_ONCE).map(async ([key, r]) => {
						try {
							const g = await readGit(this.exec, r.folder, r.machine);
							if (JSON.stringify(g) !== JSON.stringify(this.git.get(key))) {
								this.git.set(key, g);
								changed = true;
							}
						} catch {
							// Machine away or git missing: keep the last answer.
						}
						this.checked.set(key, Date.now());
					}));
					if (changed) {
						this.handlers.changed();
					}
				}
			} finally {
				this.reading = false;
			}
		})();
	}
}
