// The Files view: one repo card's folder as a tree. Following (the default), it shows the active
// card: the card last clicked in Repos, or the one whose terminal tab was focused. Pinned, it stays
// on its folder while other cards are used; a card's Show Files moves it either way. This
// computer's folders, and a sandbox's folders mounted from here, are `file:` (language servers
// work); other machines' are `hc-files:`. The folder (not the card) is kept, per window, so it
// stays when its card goes.

import { existsSync } from 'node:fs';
import * as posix from 'node:path/posix';
import * as vscode from 'vscode';
import { FILES_SCHEME, machineUri } from './filesProvider';
import { type Card, localPathOf } from './model';
import type { FilesRoot as RootMode } from './protocol';
import type { Store } from './store';

const TARGET_KEY = 'devcSidebar.filesTarget';
const FOLLOW_KEY = 'devcSidebar.filesFollow';
const ROOT_KEY = 'devcSidebar.filesRoot';

const ROOT_MODES: readonly RootMode[] = ['cwd', '/', '/workspaces'];
/** How often an unwatched root's open tree is listed again while the view shows. */
const RELIST_MS = 10000;

export interface FilesTarget {
	/** The card's key: JSON [machine, folder]. */
	key: string;
	machine: string | null;
	folder: string;
	name: string;
}

export type FilesNode =
	| { kind: 'entry'; uri: vscode.Uri; dir: boolean }
	| { kind: 'message'; text: string; tooltip?: string; icon: string };

const isDir = (t: vscode.FileType): boolean => (t & vscode.FileType.Directory) !== 0;

/** Folders first, then by name, case ignored. */
export function sortEntries(entries: [string, vscode.FileType][]): [string, vscode.FileType][] {
	return [...entries].sort((a, b) => (Number(isDir(b[1])) - Number(isDir(a[1])))
		|| a[0].localeCompare(b[0], undefined, { sensitivity: 'base' }));
}

export class FilesView implements vscode.TreeDataProvider<FilesNode>, vscode.Disposable {
	private readonly emitter = new vscode.EventEmitter<FilesNode | undefined>();
	readonly onDidChangeTreeData = this.emitter.event;
	private tree: vscode.TreeView<FilesNode> | undefined;
	private target: FilesTarget | null;
	private activeCard: Card | null = null;
	/** The root last listed, and what watches it (file:) or relists it (hc-files:). */
	private root: vscode.Uri | null = null;
	private watcher: vscode.FileSystemWatcher | undefined;
	private relist: ReturnType<typeof setInterval> | undefined;
	private pending: ReturnType<typeof setTimeout> | undefined;
	private readonly subs: vscode.Disposable[] = [];

	constructor(
		/** This window's. */
		private readonly memento: vscode.Memento,
		private readonly store: Store,
		/** The folder shown or where the tree starts changed: Repos draws it. */
		private readonly onTarget: () => void,
	) {
		this.target = memento.get<FilesTarget>(TARGET_KEY) ?? null;
	}

	attach(tree: vscode.TreeView<FilesNode>): void {
		this.tree = tree;
		this.subs.push(tree.onDidChangeVisibility(() => {
			this.schedule();
			if (tree.visible) {
				this.refresh();
			}
		}));
		this.update();
	}

	get following(): boolean {
		return this.memento.get<boolean>(FOLLOW_KEY) ?? true;
	}

	get rootMode(): RootMode {
		const m = this.memento.get<string>(ROOT_KEY);
		return ROOT_MODES.includes(m as RootMode) ? m as RootMode : 'cwd';
	}

	async setRootMode(mode: RootMode): Promise<void> {
		await this.memento.update(ROOT_KEY, mode);
		// Watched or relisted, chosen again even when the folder comes out the same.
		this.root = null;
		this.update();
		this.refresh();
		this.onTarget();
	}

	async setFollow(follow: boolean): Promise<void> {
		await this.memento.update(FOLLOW_KEY, follow);
		if (follow && this.activeCard?.folder) {
			await this.setTarget(this.activeCard, this.activeCard.folder);
		} else {
			this.update();
		}
	}

	/** A card was clicked or one of its terminals opened or focused. */
	async cardActivated(card: Card): Promise<void> {
		this.activeCard = card;
		// Other terminals (no folder at all) leaves the tree where it is.
		if (this.following && card.folder && card.key !== this.target?.key) {
			await this.setTarget(card, card.folder);
		}
	}

	refresh(): void {
		this.emitter.fire(undefined);
	}

	/** The folder a command acts in: a folder node, a file's folder, else the root. */
	folderOf(node: FilesNode | undefined): vscode.Uri | null {
		if (node?.kind === 'entry') {
			return node.dir ? node.uri : node.uri.with({ path: posix.dirname(node.uri.path) });
		}
		return this.root ?? (this.target ? this.rootFor(this.target) : null);
	}

	/**
	 * Where a folder in the tree is on the card's machine: a sandbox's folder shown from this
	 * computer maps back to its path in the sandbox.
	 */
	machinePathOf(uri: vscode.Uri): { machine: string | null; path: string } | null {
		const t = this.target;
		const root = this.rootUri;
		if (!t || !root || uri.scheme !== root.scheme || uri.authority !== root.authority) {
			return null;
		}
		const rel = posix.relative(root.path, uri.path);
		if (rel.startsWith('..')) {
			return null;
		}
		return { machine: t.machine, path: posix.join(this.rootPath(t), rel) };
	}

	get rootUri(): vscode.Uri | null {
		return this.target ? this.rootFor(this.target) : null;
	}

	dispose(): void {
		this.watcher?.dispose();
		clearInterval(this.relist);
		clearTimeout(this.pending);
		for (const s of this.subs) {
			s.dispose();
		}
		this.emitter.dispose();
	}

	// --- tree data

	async getChildren(node?: FilesNode): Promise<FilesNode[]> {
		if (node?.kind === 'message' || (node && !node.dir)) {
			return [];
		}
		const t = this.target;
		if (!t) {
			return [];
		}
		if (!node) {
			this.useRoot(this.rootFor(t));
		}
		const dir = node ? node.uri : this.root!;
		const away = dir.scheme === FILES_SCHEME && t.machine ? this.store.away[t.machine] : undefined;
		if (!node && away) {
			return [{ kind: 'message', text: `${t.machine} is away`, tooltip: away, icon: 'debug-disconnect' }];
		}
		let entries: [string, vscode.FileType][];
		try {
			entries = await vscode.workspace.fs.readDirectory(dir);
		} catch (err) {
			// A folder deep down that went away reads as empty; the root says why.
			return node ? [] : [{ kind: 'message', text: `Cannot list ${this.rootPath(t)}`, tooltip: err instanceof Error ? err.message : String(err), icon: 'error' }];
		}
		return sortEntries(entries).map(([name, type]) => ({
			kind: 'entry',
			uri: dir.with({ path: posix.join(dir.path, name) }),
			dir: isDir(type),
		}));
	}

	getTreeItem(node: FilesNode): vscode.TreeItem {
		if (node.kind === 'message') {
			const item = new vscode.TreeItem(node.text, vscode.TreeItemCollapsibleState.None);
			item.iconPath = new vscode.ThemeIcon(node.icon);
			item.tooltip = node.tooltip;
			item.contextValue = 'message';
			return item;
		}
		const item = new vscode.TreeItem(node.uri, node.dir ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None);
		item.id = node.uri.toString();
		item.contextValue = node.dir ? 'dir' : 'file';
		item.tooltip = node.uri.scheme === 'file' ? node.uri.fsPath : `${node.uri.authority}: ${node.uri.path}`;
		if (!node.dir) {
			item.command = { command: 'vscode.open', title: 'Open File', arguments: [node.uri] };
		}
		return item;
	}

	// --- state

	private async setTarget(card: Card, folder: string): Promise<void> {
		this.target = { key: card.key, machine: card.machine, folder, name: card.name };
		await this.memento.update(TARGET_KEY, this.target);
		this.update();
		this.refresh();
		this.onTarget();
	}

	/** This computer's path when the folder is here (or mounted from here), else `hc-files:`. */
	/** The path on the card's machine the tree starts at. */
	private rootPath(t: FilesTarget): string {
		const mode = this.rootMode;
		return mode === 'cwd' ? t.folder : mode;
	}

	private rootFor(t: FilesTarget): vscode.Uri {
		const path = this.rootPath(t);
		const local = localPathOf(t.machine, path, this.store.sandboxList);
		if (local !== null && (t.machine === null || existsSync(local))) {
			return vscode.Uri.file(local);
		}
		return machineUri(t.machine!, path);
	}

	/**
	 * A new root: a card's folder here is watched; anything else (a machine's files, or `/` and
	 * `/workspaces`, too big to watch) is listed again every 10 s while shown.
	 */
	private useRoot(root: vscode.Uri): void {
		if (this.root?.toString() === root.toString()) {
			return;
		}
		this.root = root;
		this.watcher?.dispose();
		this.watcher = undefined;
		if (root.scheme === 'file' && this.rootMode === 'cwd') {
			this.watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(root, '**'));
			const soon = () => {
				clearTimeout(this.pending);
				this.pending = setTimeout(() => this.refresh(), 300);
			};
			this.watcher.onDidCreate(soon);
			this.watcher.onDidDelete(soon);
		}
		this.schedule();
		void vscode.commands.executeCommand('setContext', 'devcSidebar.filesLocal', root.scheme === 'file');
	}

	private schedule(): void {
		clearInterval(this.relist);
		this.relist = undefined;
		if (this.root && !this.watcher && this.tree?.visible) {
			this.relist = setInterval(() => this.refresh(), RELIST_MS);
		}
	}

	/** The view's description and the title buttons' context. */
	private update(): void {
		const follow = this.following;
		void vscode.commands.executeCommand('setContext', 'devcSidebar.filesFollow', follow);
		void vscode.commands.executeCommand('setContext', 'devcSidebar.hasFilesTarget', this.target !== null);
		if (!this.target) {
			this.root = null;
			this.watcher?.dispose();
			this.watcher = undefined;
		}
		if (this.tree) {
			const t = this.target;
			const mode = this.rootMode;
			this.tree.description = t ? [t.name, t.machine ?? 'this computer', mode === 'cwd' ? null : mode, follow ? null : 'pinned'].filter(Boolean).join(' · ') : undefined;
			this.tree.message = undefined;
		}
	}
}
