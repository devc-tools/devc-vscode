// Cards' checkouts in VS Code's Source Control view, with git run on the checkout's machine
// through herdr-core (a sandbox's in the sandbox, another machine's there): VS Code's own Git
// sees only this computer's. A card's ● adds its checkout (kept over reloads, until closed). It
// has what VS Code's Git has: Merge / Staged / Changes, stage, unstage, discard, commit (smart
// commit, amend, undo), pull, push, sync, publish, fetch, branches, merge, rebase, stash, tags,
// remotes, a status bar branch and sync, quick diff in editors and file decorations. A file
// opens as the Files view opens it (`file:` when it is here or mounted from here, else
// `hc-files:`); its committed or staged copy is `hc-git:`. A checkout VS Code's Git already
// has (this computer's, in the workspace) is left to it.

import * as vscode from 'vscode';
import { fileUri } from './filesView';
import { parseRepoStatus, REPO_STATUS_SCRIPT, type RepoStatus, type StatusEntry } from './git';
import { type GitContent, gitUri, inActiveGroup } from './gitActions';
import { basename } from './model';
import type { Store } from './store';
import type { AttachTerminals } from './terminals';

const REPOS_KEY = 'devcSidebar.scmRepos';
const REFRESH_MS = 10000;
const NET_TIMEOUT = 180;

type Group = 'merge' | 'staged' | 'changes';

interface Place {
	machine: string | null;
	top: string;
}

const keyOf = (p: Place): string => `${p.machine ?? ''}\0${p.top}`;

class GitFailure extends Error {
	constructor(readonly what: string, readonly stderr: string) {
		super(stderr.trim().split('\n').slice(-3).join(' ') || `${what} failed`);
	}
}

/** A status letter's look: its letter, name and colour (staged colours where VS Code has them). */
function look(c: string, staged: boolean): { letter: string; name: string; color: string; deleted?: boolean } {
	switch (c) {
		case 'M': return { letter: 'M', name: 'Modified', color: staged ? 'gitDecoration.stageModifiedResourceForeground' : 'gitDecoration.modifiedResourceForeground' };
		case 'T': return { letter: 'T', name: 'Type Changed', color: 'gitDecoration.modifiedResourceForeground' };
		case 'A': return { letter: 'A', name: 'Added', color: 'gitDecoration.addedResourceForeground' };
		case 'D': return { letter: 'D', name: 'Deleted', color: staged ? 'gitDecoration.stageDeletedResourceForeground' : 'gitDecoration.deletedResourceForeground', deleted: true };
		case 'R': return { letter: 'R', name: 'Renamed', color: 'gitDecoration.renamedResourceForeground' };
		case 'C': return { letter: 'C', name: 'Copied', color: 'gitDecoration.renamedResourceForeground' };
		case '?': return { letter: 'U', name: 'Untracked', color: 'gitDecoration.untrackedResourceForeground' };
		default: return { letter: '!', name: 'Conflict', color: 'gitDecoration.conflictingResourceForeground' };
	}
}

class Res implements vscode.SourceControlResourceState {
	readonly resourceUri: vscode.Uri;
	readonly command: vscode.Command;
	readonly decorations: vscode.SourceControlResourceDecorations;
	readonly contextValue: string;
	/** Its letter, for file decorations. */
	readonly look: ReturnType<typeof look>;

	constructor(readonly repo: Repo, readonly entry: StatusEntry, readonly group: Group) {
		this.resourceUri = repo.uriOf(entry.path);
		const c = group === 'staged' ? entry.x : group === 'merge' ? '!' : entry.y;
		this.look = look(c, group === 'staged');
		this.decorations = {
			tooltip: `${group === 'staged' ? 'Index ' : ''}${this.look.name}${entry.from ? ` from ${entry.from}` : ''}`,
			strikeThrough: !!this.look.deleted,
			faded: !!this.look.deleted,
		};
		this.contextValue = entry.kind === 'untracked' ? 'untracked' : group;
		this.command = { command: 'devcSidebar.scm.openChange', title: 'Open Changes', arguments: [this] };
	}
}

class Repo implements vscode.Disposable {
	readonly sc: vscode.SourceControl;
	readonly merge: vscode.SourceControlResourceGroup;
	readonly staged: vscode.SourceControlResourceGroup;
	readonly changes: vscode.SourceControlResourceGroup;
	readonly name: string;
	readonly root: vscode.Uri;
	status: RepoStatus | null = null;
	private pending: Promise<RepoStatus | null> | null = null;
	private current: Promise<RepoStatus | null> | null = null;
	/** The merge message put in the input box, so it is put there once. */
	private mergeFilled = '';

	constructor(readonly place: Place, private readonly scm: GitScm) {
		this.name = basename(place.top);
		this.root = scm.uriOf(place.machine, place.top);
		this.sc = vscode.scm.createSourceControl('devc', place.machine ? `${this.name} · ${place.machine}` : this.name, this.root);
		this.sc.acceptInputCommand = { command: 'devcSidebar.scm.commit', title: 'Commit', arguments: [this.sc] };
		this.sc.inputBox.placeholder = 'Message (⌘Enter to commit)';
		this.sc.quickDiffProvider = { provideOriginalResource: (uri) => this.original(uri) };
		this.merge = this.sc.createResourceGroup('merge', 'Merge Changes');
		this.staged = this.sc.createResourceGroup('staged', 'Staged Changes');
		this.changes = this.sc.createResourceGroup('changes', 'Changes');
		this.merge.hideWhenEmpty = true;
		this.staged.hideWhenEmpty = true;
	}

	get machine(): string | null {
		return this.place.machine;
	}

	get top(): string {
		return this.place.top;
	}

	/** "acme" or "acme on devc-sbx-acme", for messages. */
	get where(): string {
		return this.machine ? `${this.name} on ${this.machine}` : this.name;
	}

	uriOf(path: string): vscode.Uri {
		return this.scm.uriOf(this.machine, `${this.top}/${path}`);
	}

	/** A file's path in the checkout, if it is in it. */
	relOf(uri: vscode.Uri): string | undefined {
		const root = this.scm.uriOf(this.machine, this.top);
		if (uri.scheme !== root.scheme || uri.authority !== root.authority || !uri.path.startsWith(`${root.path}/`)) {
			return undefined;
		}
		return uri.path.slice(root.path.length + 1);
	}

	/** A file's copy at HEAD (':' the index), '' for none. */
	copy(path: string, commit: string): vscode.Uri {
		return gitUri({ machine: this.machine, top: this.top, commit, path });
	}

	private original(uri: vscode.Uri): vscode.Uri | undefined {
		const rel = this.relOf(uri);
		if (rel === undefined || this.scm.builtIn(uri) || this.status?.entries.some((e) => e.path === rel && e.kind === 'untracked')) {
			return undefined;
		}
		return this.copy(rel, ':');
	}

	/** Runs git in the checkout; a non-zero exit throws GitFailure. `net`: no prompts, a long timeout. */
	async git(args: string[], opts: { net?: boolean; editor?: boolean; ok?: boolean } = {}): Promise<string> {
		const env = [...(opts.net ? ['GIT_TERMINAL_PROMPT=0'] : []), ...(opts.editor ? ['GIT_EDITOR=true'] : [])];
		const argv = env.length ? ['env', ...env, 'git', ...args] : ['git', ...args];
		const r = await this.scm.store.exec(argv, this.top, this.machine, opts.net ? NET_TIMEOUT : 60);
		this.scm.log(`[${this.where}] git ${args.join(' ')}${r.code ? ` → ${r.code}` : ''}${r.stderr.trim() ? `\n${r.stderr.trim()}` : ''}`);
		if (r.code !== 0 && !opts.ok) {
			throw new GitFailure(`git ${args[0]}`, r.stderr || r.stdout);
		}
		return r.stdout;
	}

	/** Reads the status again: one read at a time, calls while one waits share it. */
	refresh(): Promise<RepoStatus | null> {
		if (this.pending) {
			return this.pending;
		}
		const before = this.current ?? Promise.resolve(null);
		const p: Promise<RepoStatus | null> = before.catch(() => null).then(() => {
			this.pending = null;
			this.current = p;
			return this.read();
		}).finally(() => {
			if (this.current === p) {
				this.current = null;
			}
		});
		this.pending = p;
		return p;
	}

	private async read(): Promise<RepoStatus | null> {
		try {
			const r = await this.scm.store.exec(['sh', '-c', REPO_STATUS_SCRIPT], this.top, this.machine, 60);
			if (r.code !== 0) {
				this.scm.log(`[${this.where}] status → ${r.code}\n${r.stderr.trim()}`);
				return this.status;
			}
			this.apply(parseRepoStatus(r.stdout));
		} catch (err) {
			this.scm.log(`[${this.where}] status: ${err instanceof Error ? err.message : String(err)}`);
		}
		return this.status;
	}

	private apply(s: RepoStatus): void {
		this.status = s;
		const merge: Res[] = [];
		const staged: Res[] = [];
		const changes: Res[] = [];
		for (const e of s.entries) {
			if (e.kind === 'conflict') {
				merge.push(new Res(this, e, 'merge'));
			} else if (e.kind === 'untracked') {
				changes.push(new Res(this, e, 'changes'));
			} else {
				if (e.x !== '.') {
					staged.push(new Res(this, e, 'staged'));
				}
				if (e.y !== '.') {
					changes.push(new Res(this, e, 'changes'));
				}
			}
		}
		this.merge.resourceStates = merge;
		this.staged.resourceStates = staged;
		this.changes.resourceStates = changes;
		this.sc.count = merge.length + staged.length + changes.length;
		const head = s.branch ?? (s.oid ? s.oid.slice(0, 8) : 'no commits');
		this.sc.inputBox.placeholder = s.state === 'rebase'
			? 'Rebasing: ⌘Enter continues the rebase'
			: `Message (⌘Enter to commit on "${head}")`;
		if (s.state === 'merge' && s.mergeMessage && s.mergeMessage !== this.mergeFilled && !this.sc.inputBox.value) {
			this.sc.inputBox.value = s.mergeMessage;
			this.mergeFilled = s.mergeMessage;
		}
		const args = [this.sc];
		this.sc.statusBarCommands = [
			{ command: 'devcSidebar.scm.checkout', title: `$(${s.branch ? 'git-branch' : 'git-commit'}) ${head}${s.state ? ` (${s.state})` : ''}`, tooltip: `${this.where}: Checkout Branch/Tag…`, arguments: args },
			s.branch && !s.upstream
				? { command: 'devcSidebar.scm.publish', title: '$(cloud-upload)', tooltip: `Publish ${s.branch}`, arguments: args }
				: { command: 'devcSidebar.scm.sync', title: `$(sync) ${s.behind}↓ ${s.ahead}↑`, tooltip: `${this.where}: Sync (pull, then push)`, arguments: args },
		];
		this.scm.decorate(this, [...merge, ...staged, ...changes]);
		this.scm.content.changed(this.machine, this.top);
	}

	all(): Res[] {
		return [...this.merge.resourceStates, ...this.staged.resourceStates, ...this.changes.resourceStates] as Res[];
	}

	dispose(): void {
		this.sc.dispose();
	}
}

/** VS Code's Git, as far as asking which checkouts it has. */
interface BuiltInGit {
	getRepository(uri: vscode.Uri): unknown;
}

export class GitScm implements vscode.Disposable, vscode.FileDecorationProvider {
	private readonly repos = new Map<string, Repo>();
	private readonly subs: vscode.Disposable[] = [];
	private readonly out = vscode.window.createOutputChannel('devc Git');
	private readonly decorationsChanged = new vscode.EventEmitter<vscode.Uri[]>();
	readonly onDidChangeFileDecorations = this.decorationsChanged.event;
	private readonly decorations = new Map<Repo, Map<string, vscode.FileDecoration>>();
	private builtInGit: BuiltInGit | undefined;
	private saveTimer: ReturnType<typeof setTimeout> | undefined;

	constructor(
		readonly store: Store,
		readonly content: GitContent,
		private readonly terminals: AttachTerminals,
		private readonly memento: vscode.Memento,
	) {
		for (const p of memento.get<Place[]>(REPOS_KEY) ?? []) {
			this.add(p);
		}
		const timer = setInterval(() => {
			if (vscode.window.state.focused) {
				this.refreshAll();
			}
		}, REFRESH_MS);
		this.subs.push(
			{ dispose: () => clearInterval(timer) },
			{ dispose: () => clearTimeout(this.saveTimer) },
			vscode.window.onDidChangeWindowState((s) => s.focused && this.refreshAll()),
			vscode.workspace.onDidSaveTextDocument(() => {
				clearTimeout(this.saveTimer);
				this.saveTimer = setTimeout(() => this.refreshAll(), 300);
			}),
			vscode.window.registerFileDecorationProvider(this),
			this.out,
			this.decorationsChanged,
			...this.commands(),
		);
	}

	log(line: string): void {
		this.out.appendLine(line);
	}

	uriOf(machine: string | null, path: string): vscode.Uri {
		return fileUri(machine, path, this.store.sandboxList);
	}

	/** VS Code's own Git has this file's checkout. */
	builtIn(uri: vscode.Uri): boolean {
		if (uri.scheme !== 'file') {
			return false;
		}
		const ext = vscode.extensions.getExtension<{ getAPI(v: 1): BuiltInGit }>('vscode.git');
		if (!ext?.isActive) {
			return false;
		}
		try {
			this.builtInGit ??= ext.exports.getAPI(1);
			return !!this.builtInGit.getRepository(uri);
		} catch {
			// Git turned off (git.enabled), or no git on this computer.
			return false;
		}
	}

	private refreshAll(): void {
		for (const r of this.repos.values()) {
			void r.refresh();
		}
	}

	private add(p: Place): Repo {
		let repo = this.repos.get(keyOf(p));
		if (!repo) {
			repo = new Repo(p, this);
			this.repos.set(keyOf(p), repo);
			void repo.refresh();
		}
		return repo;
	}

	private save(): void {
		void this.memento.update(REPOS_KEY, [...this.repos.values()].map((r) => r.place));
	}

	/** A card's ●: its checkout in Source Control (added if new), and the view shown. */
	async open(p: Place): Promise<void> {
		if (!this.builtIn(this.uriOf(p.machine, p.top))) {
			this.add({ machine: p.machine, top: p.top });
			this.save();
		}
		await vscode.commands.executeCommand('workbench.view.scm');
	}

	decorate(repo: Repo, res: Res[]): void {
		const before = this.decorations.get(repo) ?? new Map<string, vscode.FileDecoration>();
		const now = new Map<string, vscode.FileDecoration>();
		// A file both staged and changed shows its work tree state; a conflict over both.
		for (const r of res) {
			const k = r.resourceUri.toString();
			if (!now.has(k) || r.group !== 'staged') {
				now.set(k, new vscode.FileDecoration(r.look.letter, r.decorations.tooltip, new vscode.ThemeColor(r.look.color)));
			}
		}
		this.decorations.set(repo, now);
		const changed = new Set([...before.keys(), ...now.keys()]);
		if (changed.size) {
			this.decorationsChanged.fire([...changed].map((k) => vscode.Uri.parse(k)));
		}
	}

	provideFileDecoration(uri: vscode.Uri): vscode.FileDecoration | undefined {
		if (this.builtIn(uri)) {
			return undefined;
		}
		const k = uri.toString();
		for (const m of this.decorations.values()) {
			const d = m.get(k);
			if (d) {
				return d;
			}
		}
		return undefined;
	}

	// ---- picking what a command acts on

	/** The checkout a command acts on: its argument's (a view's button), else the only one, else asked. */
	private async repoOf(arg: unknown): Promise<Repo | undefined> {
		if (arg instanceof Res) {
			return arg.repo;
		}
		for (const r of this.repos.values()) {
			if (arg === r.sc || arg === r.merge || arg === r.staged || arg === r.changes) {
				return r;
			}
		}
		const all = [...this.repos.values()];
		if (all.length <= 1) {
			if (!all.length) {
				void vscode.window.showInformationMessage('No checkout is open in Source Control: click a card\'s ● (changes) in Repos.');
			}
			return all[0];
		}
		const pick = await vscode.window.showQuickPick(all.map((r) => ({ label: r.name, description: r.machine ?? 'this computer', detail: r.top, r })), { placeHolder: 'Checkout' });
		return pick?.r;
	}

	/** The files a command acts on (several when several are selected). */
	private resOf(args: unknown[]): Res[] {
		return args.flat().filter((a): a is Res => a instanceof Res);
	}

	/** The resources of a group button's group. */
	private groupRes(arg: unknown): Res[] {
		const g = arg as vscode.SourceControlResourceGroup | undefined;
		return (g?.resourceStates ?? []).filter((a): a is Res => a instanceof Res);
	}

	/** Runs an action with progress in Source Control; a failure says what git said; reads again after. */
	private async op(repo: Repo, what: string, run: () => Promise<unknown>): Promise<boolean> {
		try {
			await vscode.window.withProgress({ location: vscode.ProgressLocation.SourceControl, title: what }, run);
			return true;
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			void vscode.window.showErrorMessage(`${what} failed in ${repo.where}: ${msg}`, 'Show Git Log').then((b) => b && this.out.show());
			return false;
		} finally {
			await repo.refresh();
			for (const c of this.store.cards()) {
				if (c.machine === repo.machine && c.git?.top === repo.top && c.folder) {
					this.store.recheckGit(c.machine, c.folder);
				}
			}
			if (repo.machine) {
				this.store.recheckIdle(repo.machine);
			}
		}
	}

	private async confirm(message: string, button: string, detail?: string): Promise<boolean> {
		return (await vscode.window.showWarningMessage(message, { modal: true, detail }, button)) === button;
	}

	// ---- commands

	private commands(): vscode.Disposable[] {
		const cmd = (id: string, run: (...args: unknown[]) => unknown) => vscode.commands.registerCommand(`devcSidebar.scm.${id}`, run);
		const onRepo = (id: string, run: (repo: Repo) => unknown) => cmd(id, async (arg) => {
			const repo = await this.repoOf(arg);
			if (repo) {
				await run(repo);
			}
		});
		return [
			cmd('openChange', (...a) => this.openChanges(this.resOf(a))),
			cmd('openFile', (...a) => this.openFiles(this.resOf(a))),
			cmd('stage', (...a) => this.stage(this.resOf(a))),
			cmd('unstage', (...a) => this.unstage(this.resOf(a))),
			cmd('discard', (...a) => this.discard(this.resOf(a))),
			cmd('stageGroup', (g) => this.stage(this.groupRes(g))),
			cmd('unstageGroup', (g) => this.unstage(this.groupRes(g))),
			cmd('discardGroup', (g) => this.discard(this.groupRes(g))),
			cmd('viewGroup', (g) => this.viewGroup(g)),
			onRepo('stageAll', (r) => this.stage(r.all().filter((x) => x.group !== 'staged'))),
			onRepo('unstageAll', (r) => this.unstage(r.staged.resourceStates as Res[])),
			onRepo('discardAll', (r) => this.discard(r.changes.resourceStates as Res[])),
			onRepo('refresh', (r) => r.refresh()),
			onRepo('viewAll', (r) => this.viewAll(r)),
			onRepo('commit', (r) => this.commit(r, 'auto')),
			onRepo('commitStaged', (r) => this.commit(r, 'staged')),
			onRepo('commitAll', (r) => this.commit(r, 'all')),
			onRepo('commitAmend', (r) => this.commit(r, 'auto', true)),
			onRepo('commitStagedAmend', (r) => this.commit(r, 'staged', true)),
			onRepo('commitAllAmend', (r) => this.commit(r, 'all', true)),
			onRepo('undoCommit', (r) => this.undoCommit(r)),
			onRepo('abort', (r) => this.abort(r)),
			onRepo('continueRebase', (r) => this.op(r, 'Continue Rebase', () => r.git(['rebase', '--continue'], { editor: true }))),
			onRepo('pull', (r) => this.pull(r, false)),
			onRepo('pullRebase', (r) => this.pull(r, true)),
			onRepo('push', (r) => this.push(r, false)),
			onRepo('pushForce', (r) => this.push(r, true)),
			onRepo('sync', (r) => this.sync(r)),
			onRepo('publish', (r) => this.publish(r)),
			onRepo('fetch', (r) => this.op(r, 'Fetch', () => r.git(['fetch'], { net: true }))),
			onRepo('fetchPrune', (r) => this.op(r, 'Fetch (Prune)', () => r.git(['fetch', '--prune'], { net: true }))),
			onRepo('fetchAll', (r) => this.op(r, 'Fetch From All Remotes', () => r.git(['fetch', '--all'], { net: true }))),
			onRepo('checkout', (r) => this.checkout(r)),
			onRepo('branch', (r) => this.createBranch(r, false)),
			onRepo('branchFrom', (r) => this.createBranch(r, true)),
			onRepo('renameBranch', (r) => this.renameBranch(r)),
			onRepo('deleteBranch', (r) => this.deleteBranch(r)),
			onRepo('merge', (r) => this.mergeOrRebase(r, 'merge')),
			onRepo('rebase', (r) => this.mergeOrRebase(r, 'rebase')),
			onRepo('stash', (r) => this.stash(r, false)),
			onRepo('stashUntracked', (r) => this.stash(r, true)),
			onRepo('stashPopLatest', (r) => this.op(r, 'Pop Stash', () => r.git(['stash', 'pop']))),
			onRepo('stashApplyLatest', (r) => this.op(r, 'Apply Stash', () => r.git(['stash', 'apply']))),
			onRepo('stashPop', (r) => this.pickStash(r, 'pop')),
			onRepo('stashApply', (r) => this.pickStash(r, 'apply')),
			onRepo('stashDrop', (r) => this.pickStash(r, 'drop')),
			onRepo('stashDropAll', (r) => this.dropAllStashes(r)),
			onRepo('tag', (r) => this.createTag(r)),
			onRepo('deleteTag', (r) => this.deleteTag(r)),
			onRepo('pushTags', (r) => this.op(r, 'Push Tags', () => r.git(['push', '--tags'], { net: true }))),
			onRepo('addRemote', (r) => this.addRemote(r)),
			onRepo('removeRemote', (r) => this.removeRemote(r)),
			onRepo('terminal', (r) => this.terminals.runShell(r.top, r.machine)),
			onRepo('close', (r) => this.close(r)),
			onRepo('showLog', () => this.out.show()),
		];
	}

	private close(r: Repo): void {
		this.repos.delete(keyOf(r.place));
		this.decorate(r, []);
		this.decorations.delete(r);
		r.dispose();
		this.save();
	}

	// ---- files

	private async openChanges(res: Res[]): Promise<void> {
		for (const r of res) {
			const e = r.entry;
			const name = basename(e.path);
			const repo = r.repo;
			if (r.group === 'merge' || e.kind === 'untracked') {
				await this.openFiles([r]);
			} else if (r.group === 'staged') {
				const left = e.x === 'A' || e.x === 'C' || !repo.status?.oid ? repo.copy(e.path, '') : repo.copy(e.from ?? e.path, repo.status.oid);
				const right = e.x === 'D' ? repo.copy(e.path, '') : repo.copy(e.path, ':');
				await inActiveGroup(() => vscode.commands.executeCommand('vscode.diff', left, right, `${name} (Index)`));
			} else {
				const right = e.y === 'D' ? repo.copy(e.path, '') : r.resourceUri;
				await inActiveGroup(() => vscode.commands.executeCommand('vscode.diff', repo.copy(e.path, ':'), right, `${name} (Working Tree)`));
			}
		}
	}

	private async openFiles(res: Res[]): Promise<void> {
		for (const r of res) {
			const deleted = (r.group === 'staged' ? r.entry.x : r.entry.y) === 'D';
			const uri = deleted && r.repo.status?.oid ? r.repo.copy(r.entry.path, r.repo.status.oid) : r.resourceUri;
			await inActiveGroup(() => vscode.window.showTextDocument(uri, { preview: false }));
		}
	}

	/** Res split by checkout, so one action is one git call per checkout. */
	private byRepo(res: Res[]): Map<Repo, Res[]> {
		const m = new Map<Repo, Res[]>();
		for (const r of res) {
			m.set(r.repo, [...(m.get(r.repo) ?? []), r]);
		}
		return m;
	}

	private async stage(res: Res[]): Promise<void> {
		for (const [repo, list] of this.byRepo(res)) {
			await this.op(repo, 'Stage', () => repo.git(['add', '-A', '--', ...list.map((r) => r.entry.path)]));
		}
	}

	private async unstage(res: Res[]): Promise<void> {
		for (const [repo, list] of this.byRepo(res.filter((r) => r.group === 'staged'))) {
			const paths = list.flatMap((r) => (r.entry.from ? [r.entry.path, r.entry.from] : [r.entry.path]));
			await this.op(repo, 'Unstage', () => (repo.status?.oid
				? repo.git(['reset', '-q', 'HEAD', '--', ...paths])
				: repo.git(['rm', '--cached', '-r', '-q', '--', ...paths])));
		}
	}

	private async discard(res: Res[]): Promise<void> {
		for (const [repo, list] of this.byRepo(res.filter((r) => r.group === 'changes'))) {
			const untracked = list.filter((r) => r.entry.kind === 'untracked').map((r) => r.entry.path);
			const tracked = list.filter((r) => r.entry.kind !== 'untracked').map((r) => r.entry.path);
			const n = list.length;
			const message = n === 1
				? (untracked.length ? `Delete ${basename(list[0].entry.path)}?` : `Discard changes in ${basename(list[0].entry.path)}?`)
				: `Discard ${n} changes${untracked.length ? `, deleting ${untracked.length} untracked file${untracked.length === 1 ? '' : 's'}` : ''}?`;
			if (!await this.confirm(message, untracked.length && !tracked.length ? 'Delete' : 'Discard', `In ${repo.where}. This can't be undone.`)) {
				continue;
			}
			await this.op(repo, 'Discard', async () => {
				if (tracked.length) {
					await repo.git(['checkout', '-q', '--', ...tracked]);
				}
				if (untracked.length) {
					await repo.git(['clean', '-f', '-q', '--', ...untracked]);
				}
			});
		}
	}

	private async multiDiff(title: string, resources: [vscode.Uri, vscode.Uri, vscode.Uri][]): Promise<void> {
		if (resources.length) {
			await inActiveGroup(() => vscode.commands.executeCommand('vscode.changes', title, resources));
		}
	}

	/** Every change against HEAD, untracked files included, in one multi-file diff. */
	private async viewAll(repo: Repo): Promise<void> {
		const s = await repo.refresh();
		if (!s) {
			return;
		}
		const oid = s.oid ?? '';
		const resources = s.entries.map((e): [vscode.Uri, vscode.Uri, vscode.Uri] => {
			const file = repo.uriOf(e.path);
			const added = e.kind === 'untracked' || e.x === 'A' || !oid;
			const left = added ? repo.copy(e.path, '') : repo.copy(e.from ?? e.path, oid);
			const right = e.y === 'D' || (e.x === 'D' && e.y === '.') ? repo.copy(e.path, '') : file;
			return [file, left, right];
		});
		if (!resources.length) {
			void vscode.window.showInformationMessage(`No changes in ${repo.where}.`);
		}
		await this.multiDiff(`Changes · ${repo.where}${s.branch ? ` (${s.branch})` : ''}`, resources);
	}

	private async viewGroup(g: unknown): Promise<void> {
		const res = this.groupRes(g);
		const repo = res[0]?.repo;
		if (!repo) {
			return;
		}
		const oid = repo.status?.oid ?? '';
		const staged = res[0].group === 'staged';
		const resources = res.filter((r) => r.group !== 'merge').map((r): [vscode.Uri, vscode.Uri, vscode.Uri] => {
			const e = r.entry;
			if (staged) {
				const left = e.x === 'A' || e.x === 'C' || !oid ? repo.copy(e.path, '') : repo.copy(e.from ?? e.path, oid);
				return [r.resourceUri, left, e.x === 'D' ? repo.copy(e.path, '') : repo.copy(e.path, ':')];
			}
			const left = e.kind === 'untracked' ? repo.copy(e.path, '') : repo.copy(e.path, ':');
			return [r.resourceUri, left, e.y === 'D' ? repo.copy(e.path, '') : r.resourceUri];
		});
		await this.multiDiff(`${staged ? 'Staged Changes' : 'Changes'} · ${repo.where}`, resources);
	}

	// ---- commits

	private async commit(repo: Repo, mode: 'auto' | 'staged' | 'all', amend = false): Promise<void> {
		const s = await repo.refresh();
		if (!s) {
			return;
		}
		if (s.state === 'rebase' && !amend) {
			await this.op(repo, 'Continue Rebase', () => repo.git(['rebase', '--continue'], { editor: true }));
			return;
		}
		const git = vscode.workspace.getConfiguration('git');
		const staged = s.entries.some((e) => e.kind === 'changed' && e.x !== '.');
		let stageFirst = mode === 'all';
		if (mode === 'staged' && !staged && !amend) {
			void vscode.window.showInformationMessage('There are no staged changes to commit.');
			return;
		}
		if (mode === 'auto' && !staged) {
			if (!s.entries.length) {
				if (!amend) {
					void vscode.window.showInformationMessage('There are no changes to commit.');
					return;
				}
			} else if (!amend || git.get<boolean>('enableSmartCommit')) {
				if (!git.get<boolean>('enableSmartCommit')) {
					const pick = await vscode.window.showWarningMessage(
						'There are no staged changes to commit.\n\nWould you like to stage all your changes and commit them directly?',
						{ modal: true }, 'Yes', 'Always');
					if (!pick) {
						return;
					}
					if (pick === 'Always') {
						await git.update('enableSmartCommit', true, vscode.ConfigurationTarget.Global);
					}
				}
				stageFirst = true;
			}
		}
		let message = repo.sc.inputBox.value.trim();
		if (!message) {
			const last = amend && s.oid ? (await repo.git(['log', '-1', '--format=%B'])).trim() : '';
			const typed = await vscode.window.showInputBox({
				title: amend ? `Amend the last commit in ${repo.where}` : `Commit in ${repo.where}`,
				prompt: 'Commit message', value: last, ignoreFocusOut: true,
			});
			if (!typed?.trim()) {
				return;
			}
			message = typed.trim();
		}
		const ok = await this.op(repo, amend ? 'Commit (Amend)' : 'Commit', async () => {
			if (stageFirst) {
				await repo.git(['add', git.get<string>('smartCommitChanges') === 'tracked' ? '-u' : '-A']);
			}
			await repo.git(['commit', ...(amend ? ['--amend'] : []), '-m', message]);
		});
		if (!ok) {
			return;
		}
		repo.sc.inputBox.value = '';
		const after = git.get<string>('postCommitCommand');
		if (after === 'push') {
			await this.push(repo, false);
		} else if (after === 'sync') {
			await this.sync(repo);
		}
	}

	private async undoCommit(repo: Repo): Promise<void> {
		const s = await repo.refresh();
		if (!s?.oid) {
			void vscode.window.showInformationMessage('There is no commit to undo.');
			return;
		}
		const message = (await repo.git(['log', '-1', '--format=%B'])).trim();
		const parent = await repo.git(['rev-parse', '-q', '--verify', 'HEAD~1'], { ok: true });
		const ok = await this.op(repo, 'Undo Last Commit', () => (parent.trim()
			? repo.git(['reset', '--soft', 'HEAD~1'])
			: repo.git(['update-ref', '-d', 'HEAD'])));
		if (ok && !repo.sc.inputBox.value) {
			repo.sc.inputBox.value = message;
		}
	}

	private async abort(repo: Repo): Promise<void> {
		const s = await repo.refresh();
		if (!s?.state) {
			void vscode.window.showInformationMessage(`No merge or rebase is in progress in ${repo.where}.`);
			return;
		}
		if (await this.confirm(`Abort the ${s.state}?`, 'Abort', `In ${repo.where}. Its changes so far are dropped.`)) {
			await this.op(repo, `Abort ${s.state === 'merge' ? 'Merge' : 'Rebase'}`, () => repo.git([s.state!, '--abort']));
			repo.sc.inputBox.value = '';
		}
	}

	// ---- remotes

	private async remotes(repo: Repo): Promise<string[]> {
		return (await repo.git(['remote'])).split('\n').map((l) => l.trim()).filter(Boolean);
	}

	private async pickRemote(repo: Repo, placeHolder: string): Promise<string | undefined> {
		const list = await this.remotes(repo);
		if (!list.length) {
			const add = await vscode.window.showWarningMessage(`${repo.where} has no remotes.`, 'Add Remote…');
			if (add) {
				await this.addRemote(repo);
			}
			return undefined;
		}
		return list.length === 1 ? list[0] : vscode.window.showQuickPick(list, { placeHolder });
	}

	private async pull(repo: Repo, rebase: boolean): Promise<boolean> {
		const s = await repo.refresh();
		if (s?.branch && !s.upstream) {
			void vscode.window.showWarningMessage(`${s.branch} has no upstream branch: publish it first.`);
			return false;
		}
		return this.op(repo, rebase ? 'Pull (Rebase)' : 'Pull', () => repo.git(rebase ? ['pull', '--rebase'] : ['pull'], { net: true, editor: true }));
	}

	private async push(repo: Repo, force: boolean): Promise<void> {
		const s = await repo.refresh();
		if (!s) {
			return;
		}
		if (!s.branch) {
			void vscode.window.showWarningMessage('HEAD is detached: check out a branch to push.');
			return;
		}
		if (!s.upstream) {
			if (await this.confirm(`${s.branch} has no upstream branch. Publish it?`, 'Publish')) {
				await this.publish(repo);
			}
			return;
		}
		if (force && !await this.confirm(`Force push ${s.branch} to ${s.upstream}?`, 'Force Push', 'With --force-with-lease: refused if the remote moved since your last fetch.')) {
			return;
		}
		await this.op(repo, force ? 'Push (Force)' : 'Push', () => repo.git(force ? ['push', '--force-with-lease'] : ['push'], { net: true }));
	}

	private async publish(repo: Repo): Promise<void> {
		const s = await repo.refresh();
		if (!s?.branch) {
			void vscode.window.showWarningMessage('HEAD is detached: check out a branch to publish.');
			return;
		}
		const remote = await this.pickRemote(repo, `Publish ${s.branch} to`);
		if (remote) {
			await this.op(repo, 'Publish Branch', () => repo.git(['push', '-u', remote, s.branch!], { net: true }));
		}
	}

	private async sync(repo: Repo): Promise<void> {
		const s = await repo.refresh();
		if (s?.branch && !s.upstream) {
			await this.publish(repo);
			return;
		}
		if (!await this.pull(repo, false)) {
			return;
		}
		if ((repo.status?.ahead ?? 0) > 0) {
			await this.op(repo, 'Push', () => repo.git(['push'], { net: true }));
		}
	}

	private async addRemote(repo: Repo): Promise<void> {
		const name = await vscode.window.showInputBox({ title: `Add Remote to ${repo.where}`, prompt: 'Remote name', value: (await this.remotes(repo)).length ? '' : 'origin' });
		if (!name?.trim()) {
			return;
		}
		const url = await vscode.window.showInputBox({ title: `Add Remote ${name.trim()}`, prompt: 'Remote URL', ignoreFocusOut: true });
		if (url?.trim()) {
			await this.op(repo, 'Add Remote', () => repo.git(['remote', 'add', name.trim(), url.trim()]));
		}
	}

	private async removeRemote(repo: Repo): Promise<void> {
		const list = await this.remotes(repo);
		const pick = list.length ? await vscode.window.showQuickPick(list, { placeHolder: 'Remote to remove' }) : undefined;
		if (pick && await this.confirm(`Remove remote ${pick}?`, 'Remove')) {
			await this.op(repo, 'Remove Remote', () => repo.git(['remote', 'remove', pick]));
		}
	}

	// ---- branches

	private async refs(repo: Repo): Promise<{ kind: 'head' | 'remote' | 'tag'; name: string; oid: string; subject: string }[]> {
		const out = await repo.git(['for-each-ref', '--sort=-committerdate', '--format=%(refname)%00%(objectname:short)%00%(subject)', 'refs/heads', 'refs/remotes', 'refs/tags']);
		return out.split('\n').filter(Boolean).flatMap((l) => {
			const [ref, oid, subject] = l.split('\0');
			const kind = ref.startsWith('refs/heads/') ? 'head' : ref.startsWith('refs/remotes/') ? 'remote' : 'tag';
			const name = ref.replace(/^refs\/(heads|remotes|tags)\//, '');
			return kind === 'remote' && name.endsWith('/HEAD') ? [] : [{ kind, name, oid, subject } as const];
		});
	}

	private async pickRef(repo: Repo, placeHolder: string, kinds: ('head' | 'remote' | 'tag')[], extra: vscode.QuickPickItem[] = []): Promise<{ kind: string; name: string } | vscode.QuickPickItem | undefined> {
		const refs = (await this.refs(repo)).filter((r) => kinds.includes(r.kind));
		const current = repo.status?.branch;
		type Item = vscode.QuickPickItem & { ref?: { kind: string; name: string } };
		const items: Item[] = [...extra];
		const titles = { head: 'branches', remote: 'remote branches', tag: 'tags' };
		for (const kind of kinds) {
			const list = refs.filter((r) => r.kind === kind);
			if (list.length) {
				items.push({ label: titles[kind], kind: vscode.QuickPickItemKind.Separator });
				for (const r of list) {
					items.push({
						label: `$(${kind === 'tag' ? 'tag' : kind === 'remote' ? 'cloud' : 'git-branch'}) ${r.name}`,
						description: `${r.oid}${kind === 'head' && r.name === current ? ' · current' : ''}`,
						detail: r.subject, ref: r,
					});
				}
			}
		}
		const pick = await vscode.window.showQuickPick(items, { placeHolder, matchOnDetail: true });
		return pick?.ref ?? pick;
	}

	private async checkout(repo: Repo): Promise<void> {
		await repo.refresh();
		const create: vscode.QuickPickItem = { label: '$(plus) Create new branch…' };
		const createFrom: vscode.QuickPickItem = { label: '$(plus) Create new branch from…' };
		const pick = await this.pickRef(repo, `Checkout in ${repo.where}`, ['head', 'remote', 'tag'], [create, createFrom]);
		if (!pick) {
			return;
		}
		if (pick === create || pick === createFrom) {
			await this.createBranch(repo, pick === createFrom);
			return;
		}
		const ref = pick as { kind: string; name: string };
		let args = ['checkout', '-q', ref.name];
		if (ref.kind === 'remote') {
			const local = ref.name.slice(ref.name.indexOf('/') + 1);
			const heads = (await this.refs(repo)).filter((r) => r.kind === 'head').map((r) => r.name);
			args = heads.includes(local) ? ['checkout', '-q', local] : ['checkout', '-q', '--track', ref.name];
		}
		await this.checkoutWith(repo, args, ref.name);
	}

	/** A checkout, offering to carry local changes over in a stash when they are in the way. */
	private async checkoutWith(repo: Repo, args: string[], name: string): Promise<void> {
		try {
			await repo.git(args);
			await this.op(repo, 'Checkout', async () => undefined);
		} catch (err) {
			const text = err instanceof GitFailure ? err.stderr : String(err);
			if (/would be overwritten|commit your changes or stash them/.test(text)
				&& await this.confirm(`Your local changes would be overwritten by checking out ${name}.`, 'Stash & Checkout', 'They are stashed, the checkout made, and the stash popped.')) {
				await this.op(repo, 'Stash & Checkout', async () => {
					await repo.git(['stash', 'push', '-u', '-m', `devc: checkout ${name}`]);
					await repo.git(args);
					await repo.git(['stash', 'pop']);
				});
				return;
			}
			await this.op(repo, 'Checkout', () => Promise.reject(err));
		}
	}

	private async branchName(repo: Repo, title: string, value = ''): Promise<string | undefined> {
		const name = await vscode.window.showInputBox({
			title, prompt: 'Branch name', value,
			validateInput: (v) => (/\s|\.\.|[~^:?*[\\]|^-|\/$|\.lock$|@\{/.test(v.trim()) ? 'Not a valid branch name' : undefined),
		});
		return name?.trim() || undefined;
	}

	private async createBranch(repo: Repo, from: boolean): Promise<void> {
		let start: string | undefined;
		if (from) {
			const pick = await this.pickRef(repo, 'Create the branch from', ['head', 'remote', 'tag']);
			if (!pick || !('name' in pick)) {
				return;
			}
			start = pick.name;
		}
		const name = await this.branchName(repo, `New branch in ${repo.where}${start ? ` from ${start}` : ''}`);
		if (name) {
			await this.op(repo, 'Create Branch', () => repo.git(['checkout', '-q', '-b', name, ...(start ? [start] : [])]));
		}
	}

	private async renameBranch(repo: Repo): Promise<void> {
		const s = await repo.refresh();
		if (!s?.branch) {
			void vscode.window.showWarningMessage('HEAD is detached: no branch to rename.');
			return;
		}
		const name = await this.branchName(repo, `Rename ${s.branch}`, s.branch);
		if (name && name !== s.branch) {
			await this.op(repo, 'Rename Branch', () => repo.git(['branch', '-m', name]));
		}
	}

	private async deleteBranch(repo: Repo): Promise<void> {
		await repo.refresh();
		const current = repo.status?.branch;
		const heads = (await this.refs(repo)).filter((r) => r.kind === 'head' && r.name !== current);
		const pick = await vscode.window.showQuickPick(heads.map((r) => ({ label: r.name, description: r.oid, detail: r.subject })), { placeHolder: 'Branch to delete' });
		if (!pick) {
			return;
		}
		try {
			await repo.git(['branch', '-d', pick.label]);
			await this.op(repo, 'Delete Branch', async () => undefined);
		} catch (err) {
			if (err instanceof GitFailure && /not fully merged/.test(err.stderr)
				&& await this.confirm(`${pick.label} is not fully merged. Delete it anyway?`, 'Force Delete')) {
				await this.op(repo, 'Delete Branch', () => repo.git(['branch', '-D', pick.label]));
			} else {
				await this.op(repo, 'Delete Branch', () => Promise.reject(err));
			}
		}
	}

	private async mergeOrRebase(repo: Repo, how: 'merge' | 'rebase'): Promise<void> {
		await repo.refresh();
		const pick = await this.pickRef(repo, how === 'merge' ? `Merge into ${repo.status?.branch ?? 'HEAD'}` : `Rebase ${repo.status?.branch ?? 'HEAD'} onto`, ['head', 'remote', 'tag']);
		if (pick && 'name' in pick) {
			await this.op(repo, how === 'merge' ? 'Merge' : 'Rebase', () => repo.git(how === 'merge' ? ['merge', '--no-edit', pick.name] : ['rebase', pick.name], { editor: true }));
		}
	}

	// ---- stashes and tags

	private async stash(repo: Repo, untracked: boolean): Promise<void> {
		const message = await vscode.window.showInputBox({ title: `Stash in ${repo.where}`, prompt: 'Stash message (optional)' });
		if (message === undefined) {
			return;
		}
		await this.op(repo, 'Stash', () => repo.git(['stash', 'push', ...(untracked ? ['-u'] : []), ...(message.trim() ? ['-m', message.trim()] : [])]));
	}

	private async pickStash(repo: Repo, how: 'pop' | 'apply' | 'drop'): Promise<void> {
		const out = await repo.git(['stash', 'list', '--format=%gd%x00%s%x00%cr']);
		const items = out.split('\n').filter(Boolean).map((l) => {
			const [ref, subject, when] = l.split('\0');
			return { label: ref, description: when, detail: subject };
		});
		if (!items.length) {
			void vscode.window.showInformationMessage(`There are no stashes in ${repo.where}.`);
			return;
		}
		const pick = await vscode.window.showQuickPick(items, { placeHolder: `Stash to ${how}`, matchOnDetail: true });
		if (!pick || (how === 'drop' && !await this.confirm(`Drop ${pick.label}?`, 'Drop', pick.detail))) {
			return;
		}
		await this.op(repo, `${how[0].toUpperCase()}${how.slice(1)} Stash`, () => repo.git(['stash', how, pick.label]));
	}

	private async dropAllStashes(repo: Repo): Promise<void> {
		if (await this.confirm(`Drop every stash in ${repo.where}?`, 'Drop All', 'This can\'t be undone.')) {
			await this.op(repo, 'Drop All Stashes', () => repo.git(['stash', 'clear']));
		}
	}

	private async createTag(repo: Repo): Promise<void> {
		const name = await vscode.window.showInputBox({ title: `New tag at HEAD in ${repo.where}`, prompt: 'Tag name' });
		if (!name?.trim()) {
			return;
		}
		const message = await vscode.window.showInputBox({ title: `Tag ${name.trim()}`, prompt: 'Message (optional; with one, an annotated tag)' });
		if (message === undefined) {
			return;
		}
		await this.op(repo, 'Create Tag', () => repo.git(message.trim() ? ['tag', '-a', name.trim(), '-m', message.trim()] : ['tag', name.trim()]));
	}

	private async deleteTag(repo: Repo): Promise<void> {
		const tags = (await this.refs(repo)).filter((r) => r.kind === 'tag');
		const pick = await vscode.window.showQuickPick(tags.map((r) => ({ label: r.name, description: r.oid, detail: r.subject })), { placeHolder: 'Tag to delete' });
		if (pick) {
			await this.op(repo, 'Delete Tag', () => repo.git(['tag', '-d', pick.label]));
		}
	}

	dispose(): void {
		for (const r of this.repos.values()) {
			r.dispose();
		}
		for (const s of this.subs) {
			s.dispose();
		}
	}
}
