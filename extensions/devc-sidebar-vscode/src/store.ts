// What the Repos view shows, kept current: every live terminal (HcSubscription), each folder's git
// (read through `machine.exec` when first seen, then at most every 20 s while the view is visible,
// six at a time) and which machines are away (`machine.list` every 5 s while visible). Repos are
// fetched on Refresh, and in the background as VS Code's git.autofetch says. No `vscode` import, so
// a script can drive it against a live herdr-core.

import { decodeExec, type HcClient, type HcExecResult, type HcMachine, type HcOpen, HcSubscription, type HcTerminal } from './hc';
import { type Counts, IDLE_STATUS_SCRIPT, parseStatuses, readGit, type Exec } from './git';
import { buildCards, discoverable, DISCOVER_SCRIPT, folderKey, type Found, parseFound, parseSandboxes, relatedToWorkspace, type Card, type GitInfo, type Row, type Sandbox, sandboxMachine, toRow, workspaceSandboxMachines } from './model';

const RECHECK_MS = 20000;
const AT_ONCE = 6;
const MACHINES_MS = 5000;
/** How often a machine's /workspaces is searched again for checkouts (Sandboxes). */
const DISCOVER_MS = 5 * 60 * 1000;
/** How often The Sandboxes section's git is read again, while it is open and the view shows. */
const IDLE_GIT_MS = 60000;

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
	/** The sandbox list has been read (or failed) once: This workspace's machines are known. */
	private sandboxesRead = false;
	private readonly checked = new Map<string, number>();
	/** The first snapshot of terminals has come. */
	private snapshot = false;
	/** Folders whose git is being read now (folderKeys). */
	private readonly inFlight = new Set<string>();
	/** Folders whose repo is known (or found not to be one, or failed): their cards are in their boxes. */
	private readonly identified = new Set<string>();
	private visible = true;
	private machineTimer: ReturnType<typeof setInterval> | undefined;
	private gitTimer: ReturnType<typeof setInterval> | undefined;
	/** machine name → why it's away */
	away: Record<string, string> = {};
	/** Checkouts under each devc machine's /workspaces, as last found. */
	readonly found = new Map<string, Found[]>();
	private readonly foundAt = new Map<string, number>();
	private readonly finding = new Set<string>();
	/** The Sandboxes section's git counts, by folderKey: read only for the folders the view asks for. */
	readonly idleGit = new Map<string, Counts>();
	/** The folders Sandboxes shows open, per machine (none while it is folded). */
	private idleFolders = new Map<string, string[]>();
	private readonly idleAt = new Map<string, number>();
	private readonly idleReading = new Set<string>();
	/** folderKeys read at least once (a folder git can't read has no counts, but was read). */
	private readonly idleRead = new Set<string>();
	/** Background fetch period (VS Code's `git.autofetchPeriod` while `git.autofetch` is on), or null. */
	private fetchMs: number | null = null;
	private fetchedAt = 0;
	private fetching = false;
	/** Every machine herdr-core has added, from the last `machine.list`. */
	private machineNames: string[] = [];
	private settleMachines!: () => void;
	/** Settles after the first `machine.list` answers (or fails). */
	readonly machinesKnown = new Promise<void>((resolve) => { this.settleMachines = resolve; });

	/**
	 * `client` for herdr-core's own calls; `execVia` for `machine.exec` (git, discovery), on
	 * connections of their own so they run side by side and never queue the Files view's calls.
	 */
	constructor(private readonly client: HcClient, open: HcOpen, private readonly handlers: StoreHandlers,
		private readonly execVia: Pick<HcClient, 'call'> = client) {
		this.sub = new HcSubscription(open, {
			changed: (map) => {
				this.snapshot = true;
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
		const r = await this.execVia.call<HcExecResult>('machine.exec', { argv, cwd, timeout, ...(machine ? { on: machine } : {}) });
		return decodeExec(r);
	};

	/**
	 * Terminals and sandboxes have come and every folder's git has been tried once (a machine away
	 * aside): cards are in their final boxes, not boxed as plain folders until their repo is known.
	 */
	get settled(): boolean {
		return this.snapshot && this.sandboxesRead && [...this.rows(), ...this.workspace.map((folder) => ({ folder, machine: null }))]
			.every((r) => !r.folder || (r.machine !== null && !!this.away[r.machine]) || this.identified.has(folderKey(r.machine, r.folder)));
	}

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
			this.gitTimer = setInterval(() => {
				this.readDue();
				this.readIdleDue();
				this.fetchDue();
			}, RECHECK_MS / 4);
			this.readIdleDue();
		}
	}

	/** A fresh snapshot, and every folder's git read again. */
	refresh(): void {
		this.checked.clear();
		this.foundAt.clear();
		// The Sandboxes section's git too, if it is open (else no folders are asked for).
		this.idleAt.clear();
		this.readIdleDue();
		// And every repo fetched, autofetch or not.
		void this.fetchAll();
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
			this.sandboxesRead = true;
			this.readingSandboxes = false;
		}
	}

	/**
	 * The folders Sandboxes shows, per machine; an empty map while it is folded. A folder not read
	 * yet is read at once; the rest every IDLE_GIT_MS, one `machine.exec` per machine.
	 */
	setIdleFolders(folders: ReadonlyMap<string, readonly string[]>): void {
		this.idleFolders = new Map([...folders].map(([m, list]) => [m, [...list]]));
		for (const [machine, list] of this.idleFolders) {
			if (list.some((f) => !this.idleRead.has(folderKey(machine, f)))) {
				this.idleAt.delete(machine);
			}
		}
		this.readIdleDue();
	}

	/** Fetches in the background every `ms` (null: only on Refresh), as VS Code's git.autofetch does its repos. */
	setAutoFetch(ms: number | null): void {
		this.fetchMs = ms;
		this.fetchDue();
	}

	private fetchDue(): void {
		if (this.visible && this.fetchMs !== null && Date.now() - this.fetchedAt > this.fetchMs) {
			void this.fetchAll();
		}
	}

	/**
	 * `git fetch` once per repo (a worktree shares its main checkout's): every In use card's, and
	 * the Sandboxes section's while it is open. Never asks for credentials; a failure is left for the next round.
	 * Then the counts are read again.
	 */
	private async fetchAll(): Promise<void> {
		if (this.fetching) {
			return;
		}
		this.fetching = true;
		this.fetchedAt = Date.now();
		try {
			const repos = new Map<string, { machine: string | null; folder: string }>();
			for (const c of this.cards()) {
				if (c.git && !(c.machine && this.away[c.machine]) && !repos.has(c.git.repoKey)) {
					repos.set(c.git.repoKey, { machine: c.machine, folder: c.git.top });
				}
			}
			for (const [machine, folders] of this.idleFolders) {
				if (this.away[machine]) {
					continue;
				}
				for (const folder of folders) {
					const f = this.found.get(machine)?.find((x) => x.folder === folder);
					const key = JSON.stringify([machine, `${f?.main ?? folder}/.git`]);
					if (!repos.has(key)) {
						repos.set(key, { machine, folder });
					}
				}
			}
			const list = [...repos.values()];
			if (!list.length) {
				// Nothing known yet (terminals still loading): try again with the next tick.
				this.fetchedAt = 0;
			}
			for (let i = 0; i < list.length; i += AT_ONCE) {
				await Promise.all(list.slice(i, i + AT_ONCE).map((r) =>
					this.exec(['env', 'GIT_TERMINAL_PROMPT=0', 'git', 'fetch', '--quiet'], r.folder, r.machine, 60).catch(() => undefined)));
			}
			this.checked.clear();
			this.readDue();
			this.idleAt.clear();
			this.readIdleDue();
		} finally {
			this.fetching = false;
		}
	}

	/** Reads a machine's Sandboxes git again now (after a push or pull from it). */
	recheckIdle(machine: string): void {
		this.idleAt.delete(machine);
		this.readIdleDue();
	}

	private readIdleDue(): void {
		if (!this.visible) {
			return;
		}
		const now = Date.now();
		for (const [machine, list] of this.idleFolders) {
			if (list.length && !this.away[machine] && !this.idleReading.has(machine) && now - (this.idleAt.get(machine) ?? 0) > IDLE_GIT_MS) {
				void this.readIdle(machine, list);
			}
		}
	}

	private async readIdle(machine: string, folders: string[]): Promise<void> {
		this.idleReading.add(machine);
		this.idleAt.set(machine, Date.now());
		try {
			const r = await this.exec(['sh', '-c', IDLE_STATUS_SCRIPT, 'sh', ...folders], '/', machine, 60);
			const counts = parseStatuses(r.stdout);
			let changed = false;
			for (const f of folders) {
				const key = folderKey(machine, f);
				const c = counts.get(f);
				if (JSON.stringify(c) !== JSON.stringify(this.idleGit.get(key))) {
					if (c) {
						this.idleGit.set(key, c);
					} else {
						this.idleGit.delete(key);
					}
					changed = true;
				}
			}
			if (changed) {
				this.handlers.changed();
			}
		} catch {
			// Unreachable now: tried again with the next round.
		} finally {
			// Failed or not, the next try is the next round's, not every redraw's.
			for (const f of folders) {
				this.idleRead.add(folderKey(machine, f));
			}
			this.idleReading.delete(machine);
		}
	}

	/** Reads a folder's git again soon (after a push or pull from the sidebar, say). */
	recheckGit(machine: string | null, folder: string): void {
		this.checked.delete(folderKey(machine, folder));
		this.readDue();
	}

	/**
	 * Reads new folders at once and known ones every RECHECK_MS, up to AT_ONCE at a time, each
	 * next one started as one ends (a big repo's slow status holds up only its own card).
	 */
	readDue(): void {
		if (!this.visible) {
			return;
		}
		const now = Date.now();
		const folders = [...this.rows(), ...this.workspace.map((folder) => ({ folder, machine: null }))];
		for (const r of folders) {
			if (this.inFlight.size >= AT_ONCE) {
				return;
			}
			const key = folderKey(r.machine, r.folder);
			if (r.folder && !this.inFlight.has(key) && !(r.machine && this.away[r.machine])
				&& (!this.git.has(key) || now - (this.checked.get(key) ?? 0) > RECHECK_MS)) {
				void this.readOne(key, r.folder, r.machine);
			}
		}
	}

	private async readOne(key: string, folder: string, machine: string | null): Promise<void> {
		this.inFlight.add(key);
		const set = (g: GitInfo | null) => {
			if (JSON.stringify(g) !== JSON.stringify(this.git.get(key))) {
				this.git.set(key, g);
				this.handlers.changed();
			}
		};
		try {
			// Who it is first (its box and label), unless already known: counts of 0 would flicker.
			set(await readGit(this.exec, folder, machine, (identity) => {
				this.identified.add(key);
				if (!this.git.get(key)) {
					set(identity);
				}
			}));
		} catch {
			// Machine away or git missing: keep the last answer.
		}
		this.identified.add(key);
		this.checked.set(key, Date.now());
		this.inFlight.delete(key);
		this.readDue();
	}
}
