// The Repos webview view: draws what the Store holds (as devc web's sidebar would) and turns the
// page's messages into herdr-core calls and VS Code terminals. The page never reaches hc.

import * as vscode from 'vscode';
import type { FilesView } from './filesView';
import type { HcClient } from './hc';
import { folderProblem, parseSources, parseWorktreeList, SOURCE_REFS_ARGV, targetProblem, worktreeAddArgv, worktreeFolderName, worktreeHome, type WorktreeSource } from './git';
import { cardTarget, gitPull, gitPush, type GitTarget } from './gitActions';
import { basename, buildBoxes, type Card, folderKey, idleRepos, WORKSPACES } from './model';
import { type AgentSession, parseSessions, resumeLine, sessionsArgv } from './sessions';
import { type FromView, type Grouping, idleRepoKey, type Scope, type ToView, type ViewState } from './protocol';
import type { Store } from './store';
import type { AttachTerminals } from './terminals';

const GROUP_KEY = 'devcSidebar.group';
const FOLDED_KEY = 'devcSidebar.folded';
const SCOPE_KEY = 'devcSidebar.scope';
const HOST_SCOPE_KEY = 'devcSidebar.hostScope';
const IDLE_OPEN_KEY = 'devcSidebar.idleOpen';
/** The longest the first drawing waits for cards' repos. */
const FIRST_DRAW_MS = 3000;
const GROUPINGS: readonly Grouping[] = ['none', 'machine', 'repo'];
/** A step's Back button, pressed. */
const BACK = Symbol('back');


export class SidebarView implements vscode.WebviewViewProvider, vscode.Disposable {
	private view: vscode.WebviewView | undefined;
	private error: string | null = null;
	private pending: ReturnType<typeof setTimeout> | undefined;
	private readonly subs: vscode.Disposable[] = [];
	private activeKey: string | null = null;
	/** Drawn once: from then on every push draws. */
	private drawn = false;
	/** When the page first asked to be drawn. */
	private since: number | undefined;
	private firstDraw: ReturnType<typeof setTimeout> | undefined;
	/** Called as the page is first drawn (cards known): to outline the card in front. */
	onFirstDraw: (() => void) | undefined;
	/** Set once both views exist. */
	files: FilesView | undefined;
	/** A card's ●: its checkout in Source Control. */
	openChanges: ((t: GitTarget) => Promise<void>) | undefined;
	/** Each folder's last listed sessions (by folderKey): what a resume may start. */
	private readonly sessionLists = new Map<string, AgentSession[]>();

	constructor(
		private readonly extensionUri: vscode.Uri,
		private readonly memento: vscode.Memento,
		/** This window's: the scope is kept per workspace. */
		private readonly windowMemento: vscode.Memento,
		private readonly store: Store,
		private readonly client: HcClient,
		private readonly terminals: AttachTerminals,
	) {}

	get group(): Grouping {
		const g = this.memento.get<string>(GROUP_KEY);
		return GROUPINGS.includes(g as Grouping) ? g as Grouping : 'machine';
	}

	async setGroup(group: Grouping): Promise<void> {
		await this.memento.update(GROUP_KEY, group);
		this.push();
	}

	get scope(): Scope {
		return this.windowMemento.get<string>(SCOPE_KEY) === 'workspace' ? 'workspace' : 'all';
	}

	async setScope(scope: Scope): Promise<void> {
		await this.windowMemento.update(SCOPE_KEY, scope);
		this.push();
	}

	/** This computer's own scope, per window; until set, what the machines' was. */
	get hostScope(): Scope {
		const s = this.windowMemento.get<string>(HOST_SCOPE_KEY);
		return s === 'workspace' || s === 'all' ? s : this.scope;
	}

	async setHostScope(scope: Scope): Promise<void> {
		await this.windowMemento.update(HOST_SCOPE_KEY, scope);
		this.push();
	}

	/** The card in front (its terminal or a file of its folder focused) becomes the active one. */
	activateCard(key: string): void {
		const card = this.card(key);
		if (card) {
			void this.activate(card);
		}
	}

	/** The card holding a terminal became active (its tab was focused). */
	activateRow(address: string): void {
		const card = this.store.cards().find((c) => c.rows.some((r) => r.address === address));
		if (card) {
			void this.activate(card);
		}
	}

	private async activate(card: Card): Promise<void> {
		if (this.activeKey !== card.key) {
			this.activeKey = card.key;
			this.push();
		}
		await this.files?.cardActivated(card);
	}

	setError(message: string | null): void {
		this.error = message;
		this.post({ type: 'error', message });
	}

	/** Coalesces bursts of events into one redraw. */
	changed(): void {
		if (this.pending === undefined) {
			this.pending = setTimeout(() => {
				this.pending = undefined;
				this.push();
			}, 100);
		}
	}

	resolveWebviewView(view: vscode.WebviewView): void {
		this.view = view;
		const dist = vscode.Uri.joinPath(this.extensionUri, 'dist', 'webview');
		view.webview.options = { enableScripts: true, localResourceRoots: [dist] };
		view.webview.html = this.html(view.webview, dist);
		this.subs.push(
			view.webview.onDidReceiveMessage((m: FromView) => void this.receive(m)),
			view.onDidChangeVisibility(() => this.store.setVisible(view.visible)),
			view.onDidDispose(() => {
				this.view = undefined;
				this.store.setVisible(false);
			}),
		);
		this.store.setVisible(view.visible);
	}

	dispose(): void {
		clearTimeout(this.pending);
		clearTimeout(this.firstDraw);
		for (const s of this.subs) {
			s.dispose();
		}
	}

	private state(): ViewState {
		const scope = this.scope;
		const hostScope = this.hostScope;
		const group = this.group;
		const all = this.store.cards();
		const related = scope === 'workspace' || hostScope === 'workspace' ? this.store.workspaceCards() : all;
		const machines = (scope === 'workspace' ? related : all).filter((c) => c.machine !== null);
		const host = (hostScope === 'workspace' ? related : all).filter((c) => c.machine === null);
		return {
			group,
			scope,
			hostScope,
			hasWorkspace: this.store.workspaceFolders.length > 0,
			folded: this.memento.get<string[]>(FOLDED_KEY) ?? [],
			boxes: buildBoxes(machines, group),
			host: buildBoxes(host, group === 'repo' ? 'repo' : 'none'),
			idle: idleRepos(this.store.found, all, scope === 'workspace' ? this.store.workspaceMachines() : undefined, this.store.idleGit),
			idleOpen: this.memento.get<string[]>(IDLE_OPEN_KEY) ?? [],
			away: this.store.away,
			activeKey: this.activeKey,
			filesRoot: this.files?.rootMode ?? 'cwd',
		};
	}

	/** Draws the page again now. */
	push(): void {
		// The first drawing waits (at most FIRST_DRAW_MS) for every card's repo, so cards don't
		// show as plain folders and then move into their repos' boxes.
		if (!this.drawn) {
			this.since ??= Date.now();
			if (!this.store.settled && Date.now() - this.since < FIRST_DRAW_MS) {
				clearTimeout(this.firstDraw);
				this.firstDraw = setTimeout(() => this.push(), 250);
				return;
			}
			this.drawn = true;
			this.onFirstDraw?.();
		}
		const state = this.state();
		// The Sandboxes section's git is read only while the section is open (its key: '*'): each
		// repo's main checkout, and the worktrees of a repo that is open.
		const open = new Set(state.idleOpen);
		this.store.setIdleFolders(new Map(open.has('*') ? state.idle.map((v) => [v.machine, v.repos.flatMap((r) => [
			...(r.main ? [r.main.folder] : []),
			...(open.has(idleRepoKey(v.machine, r.folder)) ? r.worktrees.map((w) => w.folder) : []),
		])]) : []));
		this.post({ type: 'state', state });
	}

	private post(msg: ToView): void {
		void this.view?.webview.postMessage(msg);
	}

	private async gitAction(action: 'push' | 'pull' | 'changes', target: GitTarget): Promise<void> {
		if (action === 'changes') {
			await this.openChanges?.(target);
		} else {
			await (action === 'push' ? gitPush : gitPull)(this.store, target);
		}
	}

	/** A Sandboxes checkout as git actions see it: only one Sandboxes lists, with counts read. */
	private idleTarget(machine: string, folder: string): GitTarget | undefined {
		const f = this.store.found.get(machine)?.find((x) => x.folder === folder);
		const counts = this.store.idleGit.get(folderKey(machine, folder));
		if (!f || !counts) {
			return undefined;
		}
		return {
			name: basename(folder), machine, top: folder, branch: f.branch, ...counts,
			recheck: () => this.store.recheckIdle(machine),
		};
	}

	private card(key: string): Card | undefined {
		return this.store.cards().find((c) => c.key === key);
	}

	private async receive(m: FromView): Promise<void> {
		try {
			switch (m.type) {
				case 'ready':
					this.push();
					this.post({ type: 'error', message: this.error });
					break;
				case 'openRow': {
					const row = this.store.rows().find((r) => r.address === m.address);
					if (row) {
						this.terminals.show(row.address, row.label, row.machine);
						this.activateRow(row.address);
					}
					break;
				}
				case 'listSessions':
					await this.listSessions(m.machine, m.folder);
					break;
				case 'resumeSession':
					await this.resumeSession(m.machine, m.folder, m.id);
					break;
				case 'openCard': {
					const card = this.card(m.key);
					if (card) {
						await this.activate(card);
					}
					const row = card?.rows[0];
					// A workspace repo with no terminal yet only becomes active: its + starts one.
					if (row) {
						this.terminals.show(row.address, row.label, row.machine);
					}
					break;
				}
				case 'endRow': {
					const row = this.store.rows().find((r) => r.address === m.address);
					if (!row) {
						break;
					}
					const yes = await vscode.window.showWarningMessage(`End ${row.label}?`, { modal: true, detail: "Ends this terminal's program and removes it." }, 'End');
					if (yes === 'End') {
						// The core answers a kill only once the terminal has finished, so rm never meets a
						// live one; without rm the finished record stays in `hc ls --all`.
						await this.client.call('terminal.kill', { terminal: row.address });
						await this.client.call('terminal.rm', { terminal: row.address });
					}
					break;
				}
				case 'newTerminal': {
					const card = this.card(m.key);
					if (card) {
						await this.activate(card);
						await this.newTerminal(card);
					}
					break;
				}
				case 'newWorktree': {
					const card = this.card(m.key);
					if (card?.git) {
						await this.activate(card);
						await this.newWorktree(card.machine, card.git.top, card.name, card.git.branch);
					}
					break;
				}
				case 'setGroup':
					await this.setGroup(m.group);
					break;
				case 'setScope':
					await this.setScope(m.scope);
					break;
				case 'setHostScope':
					await this.setHostScope(m.scope);
					break;
				case 'toggleIdle': {
					const open = new Set(this.memento.get<string[]>(IDLE_OPEN_KEY) ?? []);
					if (!open.delete(m.key)) {
						open.add(m.key);
					}
					await this.memento.update(IDLE_OPEN_KEY, [...open]);
					this.push();
					break;
				}
				case 'newIdleTerminal':
					if (this.isFound(m.machine, m.folder)) {
						await this.terminals.runShell(m.folder, m.machine);
					}
					break;
				case 'newIdleWorktree':
					if (m.folder !== WORKSPACES && this.isFound(m.machine, m.folder)) {
						const f = this.store.found.get(m.machine)?.find((x) => x.folder === m.folder);
						await this.newWorktree(m.machine, m.folder, basename(m.folder), f?.branch ?? null);
					}
					break;
				case 'setFilesRoot':
					await this.files?.setRootMode(m.root);
					break;
				case 'git': {
					const card = this.card(m.key);
					if (card) {
						const target = cardTarget(card, this.store);
						if (target) {
							await this.gitAction(m.action, target);
						}
					}
					break;
				}
				case 'idleGit': {
					const target = this.idleTarget(m.machine, m.folder);
					if (target) {
						await this.gitAction(m.action, target);
					}
					break;
				}
				case 'toggleBox': {
					const folded = new Set(this.memento.get<string[]>(FOLDED_KEY) ?? []);
					if (folded.has(m.key)) {
						folded.delete(m.key);
					} else {
						folded.add(m.key);
					}
					await this.memento.update(FOLDED_KEY, [...folded]);
					this.push();
					break;
				}
			}
		} catch (err) {
			void vscode.window.showErrorMessage(`devc Sidebar: ${err instanceof Error ? err.message : String(err)}`);
		}
	}

	/** A folder the page shows: a card's, or one Sandboxes lists. Only those are listed or resumed in. */
	private isShown(machine: string | null, folder: string): boolean {
		return this.store.cards().some((c) => c.machine === machine && c.folder === folder) || (machine !== null && this.isFound(machine, folder));
	}

	/**
	 * Lists a folder's past Claude sessions on its machine and sends them to the page, each with
	 * the terminal of ours a live Claude process has it open in.
	 */
	private async listSessions(machine: string | null, folder: string): Promise<void> {
		if (!this.isShown(machine, folder)) {
			return;
		}
		let sessions: AgentSession[] = [];
		let error: string | null = null;
		try {
			const r = await this.store.exec(sessionsArgv(folder), '/', machine, 30);
			if (r.code !== 0) {
				throw new Error(r.stderr.trim() || `exit ${r.code}`);
			}
			sessions = parseSessions(r.stdout, folder);
			this.sessionLists.set(folderKey(machine, folder), sessions);
		} catch (err) {
			error = err instanceof Error ? err.message : String(err);
		}
		const addresses = new Set(this.store.rows().map((r) => r.address));
		this.post({
			type: 'sessions', machine, folder, error,
			sessions: sessions.map((x) => {
				const address = x.terminal && (machine ? `${machine}/${x.terminal}` : x.terminal);
				return { id: x.id, title: x.title, cwd: x.cwd, updated: x.updated, address: address && addresses.has(address) ? address : null };
			}),
		});
	}

	/**
	 * A listed session: the terminal of ours it runs in, else `claude --resume` in a new shell at
	 * the folder it started in, on its machine; listed again once Claude has had time to start.
	 */
	private async resumeSession(machine: string | null, folder: string, id: string): Promise<void> {
		const listed = this.sessionLists.get(folderKey(machine, folder))?.find((x) => x.id === id);
		if (!listed) {
			return;
		}
		const address = listed.terminal && (machine ? `${machine}/${listed.terminal}` : listed.terminal);
		const row = address ? this.store.rows().find((r) => r.address === address) : undefined;
		if (row) {
			this.terminals.show(row.address, row.label, row.machine);
			this.activateRow(row.address);
			return;
		}
		const started = await this.terminals.startShell(listed.cwd, machine, resumeLine(listed.id));
		this.terminals.show(started, 'claude', machine);
		setTimeout(() => void this.listSessions(machine, folder), 5000);
	}

	/** A folder Sandboxes lists: only those are acted on from the page. */
	private isFound(machine: string, folder: string): boolean {
		const found = this.store.found.get(machine);
		// /workspaces itself is listed for a machine with nothing found there.
		return (folder === WORKSPACES && found?.length === 0) || (found?.some((f) => f.folder === folder) ?? false);
	}

	/** A shell in the card's folder, on its machine, attached here. */
	private async newTerminal(card: Card): Promise<void> {
		await this.terminals.runShell(card.folder ?? card.rows[0]?.folder, card.machine);
	}

	/**
	 * A worktree of the repo a checkout (main or worktree) is in, on its machine, in three steps
	 * (Back goes to the one before): a source branch (the checkout's, unless another is picked), its
	 * local branch (the source's name, unless another is typed; not one a worktree is on), its folder
	 * (the branch, `/` as `-`; not one that exists) in {@link worktreeHome}. Then a shell in it.
	 */
	private async newWorktree(machine: string | null, folder: string, name: string, branch: string | null): Promise<void> {
		const exec = (argv: string[], cwd = folder, timeout = 15) => this.store.exec(argv, cwd, machine, timeout);
		// What steps 2 and 3 check against, read while step 1 is open.
		const facts = (async () => {
			const [common, list] = await Promise.all([
				exec(['git', 'rev-parse', '--path-format=absolute', '--git-common-dir']),
				exec(['git', 'worktree', 'list', '--porcelain']),
			]);
			if (common.code !== 0) {
				throw new Error(common.stderr.trim() || 'git rev-parse failed');
			}
			const home = worktreeHome(common.stdout.trim());
			const ls = await exec(['ls', '-A', '--', home], '/');
			return { home, worktrees: parseWorktreeList(list.code === 0 ? list.stdout : ''), taken: new Set(ls.code === 0 ? ls.stdout.split('\n').filter(Boolean) : []) };
		})();
		facts.catch(() => undefined);
		const title = `New Worktree of ${name}`;
		let sources: WorktreeSource[] = [];
		let source: WorktreeSource | undefined;
		let target = '';
		let folderName = '';
		let step = 1;
		while (step) {
			if (step === 1) {
				const picked = await this.pickSource(title, exec, branch, source, (s) => { sources = s; });
				if (!picked) {
					return;
				}
				if (picked.kind !== source?.kind || picked.ref !== source.ref) {
					target = '';
				}
				source = picked;
				step = 2;
				continue;
			}
			const f = await facts;
			if (step === 2) {
				const src = source!;
				const typed = await this.askName({
					title: `${title} (2/3)`, value: target || src.local,
					prompt: `The worktree's local branch, from ${src.kind === 'commit' ? `${src.oid} (this checkout's commit)` : src.ref}`,
					problem: (v) => targetProblem(v, src, sources, f.worktrees),
					note: (v) => src.kind === 'local' && src.ref === v ? `Checks out ${v}` : src.kind === 'remote' && src.local === v ? `New branch ${v} tracking ${src.ref}` : `New branch ${v} from ${src.ref === 'HEAD' ? src.oid : src.ref}`,
				});
				if (typed === undefined) {
					return;
				}
				if (typed === BACK) {
					step = 1;
					continue;
				}
				if (typed !== target) {
					folderName = '';
				}
				target = typed;
				step = 3;
				continue;
			}
			const typed = await this.askName({
				title: `${title} (3/3)`, value: folderName || worktreeFolderName(target),
				prompt: `The worktree's folder, in ${f.home}`,
				problem: (v) => folderProblem(v) ?? (f.taken.has(v) ? `${f.home}/${v} already exists` : undefined),
				note: (v) => `${f.home}/${v}`,
			});
			if (typed === undefined) {
				return;
			}
			if (typed === BACK) {
				step = 2;
				continue;
			}
			folderName = typed;
			step = 0;
		}
		const { home } = await facts;
		const path = `${home}/${folderName}`;
		await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Adding worktree ${path}…` }, async () => {
			const r = await exec(worktreeAddArgv(path, target, source!), folder, 120);
			if (r.code !== 0) {
				throw new Error(r.stderr.trim() || `git worktree add failed (${r.code ?? 'signal'})`);
			}
		});
		await this.terminals.runShell(path, machine);
	}

	/**
	 * Step 1: branches (local, then remote) newest first, `current` (or `again`, coming Back) the
	 * active one; a checkout on no branch adds its commit first. Shown at once, again after a fetch.
	 */
	private async pickSource(title: string, exec: (argv: string[], cwd?: string, timeout?: number) => Promise<{ code: number | null; stdout: string; stderr: string }>,
		current: string | null, again: WorktreeSource | undefined, loaded: (s: WorktreeSource[]) => void): Promise<WorktreeSource | undefined> {
		type Item = vscode.QuickPickItem & { source?: WorktreeSource };
		const qp = vscode.window.createQuickPick<Item>();
		qp.title = `${title} (1/3)`;
		qp.placeholder = 'The branch to start from';
		qp.matchOnDescription = true;
		qp.matchOnDetail = true;
		qp.busy = true;
		let closed = false;
		let sources: WorktreeSource[] = [];
		const load = async (): Promise<void> => {
			const [refs, head] = await Promise.all([exec(SOURCE_REFS_ARGV), exec(['git', 'log', '-1', '--format=%h%x00%s'])]);
			if (refs.code !== 0) {
				return;
			}
			sources = parseSources(refs.stdout);
			if ((!current || current === 'detached') && head.code === 0) {
				const [oid = '', subject = ''] = head.stdout.trim().split('\0');
				sources.unshift({ ref: 'HEAD', kind: 'commit', local: '', oid, subject });
			}
			loaded(sources);
		};
		const key = (s: WorktreeSource): string => `${s.kind}:${s.ref}`;
		const draw = (): void => {
			if (closed) {
				return;
			}
			const keep = qp.activeItems[0]?.source ?? again ?? sources.find((s) => s.kind === 'local' && s.ref === current) ?? sources.find((s) => s.kind === 'commit');
			const items: Item[] = [];
			const groups = [['', sources.filter((s) => s.kind === 'commit')], ['branches', sources.filter((s) => s.kind === 'local')], ['remote branches', sources.filter((s) => s.kind === 'remote')]] as const;
			for (const [label, list] of groups) {
				if (list.length && label) {
					items.push({ label, kind: vscode.QuickPickItemKind.Separator });
				}
				for (const s of list) {
					const icon = s.kind === 'commit' ? 'git-commit' : s.kind === 'remote' ? 'cloud' : 'git-branch';
					const text = s.kind === 'commit' ? 'This checkout\'s commit' : s.ref;
					items.push({ label: `$(${icon}) ${text}`, description: `${s.oid}${s.kind === 'local' && s.ref === current ? ' · this checkout' : ''}`, detail: s.subject, source: s });
				}
			}
			qp.items = items;
			const active = keep && items.find((i) => i.source && key(i.source) === key(keep));
			if (active) {
				qp.activeItems = [active];
			}
		};
		const done = new Promise<WorktreeSource | undefined>((resolve) => {
			qp.onDidAccept(() => {
				const it = qp.selectedItems[0] ?? qp.activeItems[0];
				if (it?.source) {
					resolve(it.source);
					qp.hide();
				}
			});
			qp.onDidHide(() => {
				closed = true;
				resolve(undefined);
				qp.dispose();
			});
		});
		qp.show();
		void (async () => {
			await load().catch(() => undefined);
			draw();
			// Then fetch, so a branch just pushed from elsewhere is there; never asks for credentials.
			await exec(['env', 'GIT_TERMINAL_PROMPT=0', 'git', 'fetch', '--quiet'], undefined, 60).catch(() => undefined);
			const before = sources.map(key).join('\n');
			await load().catch(() => undefined);
			if (sources.map(key).join('\n') !== before) {
				draw();
			}
			if (!closed) {
				qp.busy = false;
			}
		})();
		return done;
	}

	/** Steps 2 and 3: a name, checked as typed (an error stops Enter), with a Back button. */
	private askName(o: { title: string; value: string; prompt: string; problem: (v: string) => string | undefined; note: (v: string) => string }): Promise<string | typeof BACK | undefined> {
		const box = vscode.window.createInputBox();
		box.title = o.title;
		box.prompt = o.prompt;
		box.value = o.value;
		box.buttons = [vscode.QuickInputButtons.Back];
		const check = (): string | undefined => {
			const v = box.value.trim();
			const problem = o.problem(v);
			box.validationMessage = problem
				? { message: problem, severity: vscode.InputBoxValidationSeverity.Error }
				: { message: o.note(v), severity: vscode.InputBoxValidationSeverity.Info };
			return problem;
		};
		return new Promise((resolve) => {
			box.onDidChangeValue(() => check());
			box.onDidTriggerButton((b) => {
				if (b === vscode.QuickInputButtons.Back) {
					resolve(BACK);
					box.hide();
				}
			});
			box.onDidAccept(() => {
				if (!check()) {
					resolve(box.value.trim());
					box.hide();
				}
			});
			box.onDidHide(() => {
				resolve(undefined);
				box.dispose();
			});
			box.show();
			check();
		});
	}

	private html(webview: vscode.Webview, dist: vscode.Uri): string {
		const nonce = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
		const script = webview.asWebviewUri(vscode.Uri.joinPath(dist, 'sidebar.js'));
		const style = webview.asWebviewUri(vscode.Uri.joinPath(dist, 'sidebar.css'));
		return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="${style}">
</head>
<body>
<div id="app"></div>
<script nonce="${nonce}" src="${script}"></script>
</body>
</html>`;
	}
}
