// The Repos webview view: draws what the Store holds (as devc web's sidebar would) and turns the
// page's messages into herdr-core calls and VS Code terminals. The page never reaches hc.

import * as vscode from 'vscode';
import type { FilesView } from './filesView';
import type { HcClient } from './hc';
import { branchProblem, parseWorktreeBranches, WORKTREE_REFS_ARGV, worktreeAddArgv, type WorktreeBranch, worktreeBranches, worktreePath } from './git';
import { cardTarget, gitPull, gitPush, type GitTarget } from './gitActions';
import { basename, buildBoxes, type Card, folderKey, idleRepos } from './model';
import type { FromView, Grouping, Scope, ToView, ViewState } from './protocol';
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
		// Not in use's git is read only while the section is open (its key: '*').
		const open = state.idleOpen.includes('*');
		this.store.setIdleFolders(new Map(open ? state.idle.map((v) => [v.machine, v.items.map((it) => it.folder)]) : []));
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

	/** A Not in use checkout as git actions see it: only one Not in use lists, with counts read. */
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
					if (card?.git && !card.git.linked) {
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
					if (!open.delete(m.machine)) {
						open.add(m.machine);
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
					if (this.isFound(m.machine, m.folder, true)) {
						await this.newWorktree(m.machine, m.folder, basename(m.folder), null);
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

	/** A folder Not in use lists (`main`: a main checkout): only those are acted on from the page. */
	private isFound(machine: string, folder: string, main = false): boolean {
		return this.store.found.get(machine)?.some((f) => f.folder === folder && (!main || f.main === null)) ?? false;
	}

	/** A shell in the card's folder, on its machine, attached here. */
	private async newTerminal(card: Card): Promise<void> {
		await this.terminals.runShell(card.folder ?? card.rows[0]?.folder, card.machine);
	}

	/**
	 * A worktree of a primary checkout, on its machine: `<top>.worktrees/<branch>` (slashes as
	 * `-`). The branch is picked from the repo's (a remote one gets a local branch tracking it) or
	 * typed as a new one from the checkout's HEAD. The list shows at once and again after a fetch.
	 * Then a shell in it, so its card shows.
	 */
	private async newWorktree(machine: string | null, top: string, name: string, branch: string | null): Promise<void> {
		const picked = await this.pickWorktreeBranch(machine, top, name, branch);
		if (!picked) {
			return;
		}
		const path = worktreePath(top, picked.name);
		await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Adding worktree ${path}…` }, async () => {
			const r = await this.store.exec(worktreeAddArgv(path, picked.name, picked.from), top, machine, 120);
			if (r.code !== 0) {
				throw new Error(r.stderr.trim() || `git worktree add failed (${r.code ?? 'signal'})`);
			}
		});
		await this.terminals.runShell(path, machine);
	}

	/** New Worktree's branch: an existing one (`from`), or a typed new name (`from` null). */
	private async pickWorktreeBranch(machine: string | null, top: string, name: string, head: string | null): Promise<{ name: string; from: WorktreeBranch | null } | undefined> {
		type Item = vscode.QuickPickItem & { branch?: WorktreeBranch; create?: string };
		const qp = vscode.window.createQuickPick<Item>();
		qp.title = `New Worktree of ${name}`;
		qp.placeholder = `Pick a branch, or type a new one (made from ${head ?? 'HEAD'}); it goes in ${top}.worktrees/`;
		qp.matchOnDescription = true;
		qp.matchOnDetail = true;
		qp.busy = true;
		let branches: WorktreeBranch[] = [];
		let closed = false;
		const load = async (): Promise<void> => {
			const [refs, list] = await Promise.all([
				this.store.exec(WORKTREE_REFS_ARGV, top, machine, 15),
				this.store.exec(['git', 'worktree', 'list', '--porcelain'], top, machine, 15),
			]);
			if (refs.code === 0) {
				branches = worktreeBranches(refs.stdout, parseWorktreeBranches(list.code === 0 ? list.stdout : ''));
			}
		};
		const draw = (): void => {
			if (closed) {
				return;
			}
			const typed = qp.value.trim();
			const items: Item[] = [];
			// A new branch only for a name no branch (nor remote one, as origin/x) has.
			const known = branches.some((b) => b.name === typed || b.remote === typed);
			if (typed && !known) {
				const problem = branchProblem(typed);
				items.push(problem
					? { label: `$(error) ${typed}`, description: problem, alwaysShow: true }
					: { label: `$(plus) New branch ${typed}`, description: `from ${head ?? 'HEAD'}`, alwaysShow: true, create: typed });
			}
			for (const [title, list] of [['branches', branches.filter((b) => !b.remote)], ['remote branches', branches.filter((b) => b.remote)]] as const) {
				if (list.length) {
					items.push({ label: title, kind: vscode.QuickPickItemKind.Separator });
					for (const b of list) {
						items.push({ label: `$(${b.remote ? 'cloud' : 'git-branch'}) ${b.remote ?? b.name}`, description: b.oid, detail: b.subject, branch: b });
					}
				}
			}
			qp.items = items;
		};
		const done = new Promise<{ name: string; from: WorktreeBranch | null } | undefined>((resolve) => {
			qp.onDidChangeValue(draw);
			qp.onDidAccept(() => {
				const it = qp.selectedItems[0] ?? qp.activeItems[0];
				if (it?.branch) {
					resolve({ name: it.branch.name, from: it.branch });
				} else if (it?.create) {
					resolve({ name: it.create, from: null });
				} else {
					return;
				}
				qp.hide();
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
			await this.store.exec(['env', 'GIT_TERMINAL_PROMPT=0', 'git', 'fetch', '--quiet'], top, machine, 60).catch(() => undefined);
			const before = branches.map((b) => b.remote ?? b.name).join('\n');
			await load().catch(() => undefined);
			if (branches.map((b) => b.remote ?? b.name).join('\n') !== before) {
				draw();
			}
			if (!closed) {
				qp.busy = false;
			}
		})();
		return done;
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
