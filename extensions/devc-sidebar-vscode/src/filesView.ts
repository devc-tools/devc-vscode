// The Files view: one repo card's folder as a tree. Following (the default), it shows the active
// card: the card last clicked in Repos, or the one whose terminal tab was focused. Pinned, it stays
// on its folder while other cards are used; a card's Show Files moves it either way. This
// computer's folders, and a sandbox's folders mounted from here, are `file:` (language servers
// work); other machines' are `hc-files:`. The folder (not the card) is kept, per window, so it
// stays when its card goes. Places, instead of one folder, lists a few at the top: on a machine
// its ~, /host and /workspaces (those there); on This computer the folders with terminals.

import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import * as posix from 'node:path/posix';
import * as vscode from 'vscode';
import { FILES_SCHEME, machineUri } from './filesProvider';
import { type Card, localPathOf, type Sandbox, sessionFolders, tildePath } from './model';
import type { FilesRoot as RootMode } from './protocol';
import type { Store } from './store';

const TARGET_KEY = 'devcSidebar.filesTarget';
const FOLLOW_KEY = 'devcSidebar.filesFollow';
const ROOT_KEY = 'devcSidebar.filesRoot';

const ROOT_MODES: readonly RootMode[] = ['cwd', '/', 'places'];
/** How often an unwatched root's open tree is listed again while the view shows. */
const RELIST_MS = 10000;

export interface FilesTarget {
	/** The card's key: JSON [machine, folder]. */
	key: string;
	machine: string | null;
	folder: string;
	name: string;
}

/** A folder Places lists: its path on the machine, how it reads, where its files come from. */
interface Place {
	path: string;
	label: string;
	uri: vscode.Uri;
}

export type FilesNode =
	/** `place`: a folder Places lists (no rename or delete), labeled `label`. */
	| { kind: 'entry'; uri: vscode.Uri; dir: boolean; place?: { label: string; path: string } }
	| { kind: 'message'; text: string; tooltip?: string; icon: string };

const isDir = (t: vscode.FileType): boolean => (t & vscode.FileType.Directory) !== 0;

/** Folders first, then by name, case ignored. */
export function sortEntries(entries: [string, vscode.FileType][]): [string, vscode.FileType][] {
	return [...entries].sort((a, b) => (Number(isDir(b[1])) - Number(isDir(a[1])))
		|| a[0].localeCompare(b[0], undefined, { sensitivity: 'base' }));
}

/** A machine's file: this computer's path when it is here (or mounted from here), else `hc-files:`. */
export function fileUri(machine: string | null, path: string, sandboxes: readonly Sandbox[]): vscode.Uri {
	const local = localPathOf(machine, path, sandboxes);
	if (local !== null && (machine === null || existsSync(local))) {
		return vscode.Uri.file(local);
	}
	return machineUri(machine!, path);
}

export class FilesView implements vscode.TreeDataProvider<FilesNode>, vscode.Disposable {
	private readonly emitter = new vscode.EventEmitter<FilesNode | undefined>();
	readonly onDidChangeTreeData = this.emitter.event;
	private tree: vscode.TreeView<FilesNode> | undefined;
	private target: FilesTarget | null;
	private activeCard: Card | null = null;
	/** The root last listed, and what watches it (file:) or relists it (hc-files:). */
	private root: vscode.Uri | null = null;
	/** Places' folders as last listed (Places only). */
	private places: Place[] = [];
	/** Each machine's home, as `$HOME` said. */
	private readonly homes = new Map<string, string>();
	/** A root (or Places) is listed: relisted while shown unless watched. */
	private listing = false;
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
		// `/workspaces` was what Places replaced.
		return m === '/workspaces' ? 'places' : ROOT_MODES.includes(m as RootMode) ? m as RootMode : 'cwd';
	}

	async setRootMode(mode: RootMode): Promise<void> {
		await this.memento.update(ROOT_KEY, mode);
		// Watched or relisted, chosen again even when the folder comes out the same.
		this.root = null;
		this.places = [];
		this.listing = false;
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

	/** The folder a command acts in: a folder node, a file's folder, else the root (none in Places). */
	folderOf(node: FilesNode | undefined): vscode.Uri | null {
		if (node?.kind === 'entry') {
			return node.dir ? node.uri : node.uri.with({ path: posix.dirname(node.uri.path) });
		}
		return this.rootUri;
	}

	/**
	 * Where a folder in the tree is on the card's machine: a sandbox's folder shown from this
	 * computer maps back to its path in the sandbox.
	 */
	machinePathOf(uri: vscode.Uri): { machine: string | null; path: string } | null {
		const t = this.target;
		if (!t) {
			return null;
		}
		const roots = this.rootMode === 'places' ? this.places : [{ uri: this.rootFor(t), path: this.rootPath(t) }];
		for (const r of roots) {
			const rel = posix.relative(r.uri.path, uri.path);
			if (uri.scheme === r.uri.scheme && uri.authority === r.uri.authority && !rel.startsWith('..') && !posix.isAbsolute(rel)) {
				return { machine: t.machine, path: posix.join(r.path, rel) };
			}
		}
		return null;
	}

	/** The one folder the tree starts at; none in Places. */
	get rootUri(): vscode.Uri | null {
		return this.target && this.rootMode !== 'places' ? this.rootFor(this.target) : null;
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
		if (!node && this.rootMode === 'places') {
			return this.placeNodes(t);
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

	/** Places' top: its folders that are there, each a tree. */
	private async placeNodes(t: FilesTarget): Promise<FilesNode[]> {
		this.useRoot(null);
		const away = t.machine ? this.store.away[t.machine] : undefined;
		if (away) {
			this.places = [];
			return [{ kind: 'message', text: `${t.machine} is away`, tooltip: away, icon: 'debug-disconnect' }];
		}
		this.places = await this.findPlaces(t.machine);
		if (!this.places.length) {
			return [{
				kind: 'message',
				text: t.machine ? `No ~, /host or /workspaces on ${t.machine}` : 'No terminals on this computer',
				icon: 'info',
			}];
		}
		return this.places.map((p) => ({ kind: 'entry', uri: p.uri, dir: true, place: { label: p.label, path: p.path } }));
	}

	/** On a machine its ~, /host and /workspaces, those there; on This computer its terminals' folders. */
	private async findPlaces(machine: string | null): Promise<Place[]> {
		if (machine === null) {
			const home = homedir();
			return sessionFolders(this.store.cards()).map((path) => ({ path, label: tildePath(path, home), uri: vscode.Uri.file(path) }));
		}
		const home = await this.homeOf(machine);
		const wanted = [...new Set([home, '/host', '/workspaces'].filter((p): p is string => !!p))];
		const found = await Promise.all(wanted.map(async (path): Promise<Place | null> => {
			const uri = this.uriFor(machine, path);
			try {
				const st = await vscode.workspace.fs.stat(uri);
				return isDir(st.type) ? { path, label: path === home ? '~' : path, uri } : null;
			} catch {
				return null;
			}
		}));
		return found.filter((p): p is Place => p !== null);
	}

	/** The machine's `$HOME`; null when it can't say (asked again next time). */
	private async homeOf(machine: string): Promise<string | null> {
		const known = this.homes.get(machine);
		if (known) {
			return known;
		}
		try {
			const r = await this.store.exec(['sh', '-c', 'printf %s "$HOME"'], '/', machine, 15);
			const home = r.code === 0 ? r.stdout.trim() : '';
			if (home.startsWith('/') && home !== '/') {
				this.homes.set(machine, home);
				return home;
			}
		} catch {
			// Unreachable now.
		}
		return null;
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
		item.contextValue = node.place ? 'place' : node.dir ? 'dir' : 'file';
		item.tooltip = node.uri.scheme === 'file' ? node.uri.fsPath : `${node.uri.authority}: ${node.uri.path}`;
		if (node.place) {
			item.label = node.place.label;
		}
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

	/** The path on the card's machine the tree starts at (not Places). */
	private rootPath(t: FilesTarget): string {
		const mode = this.rootMode;
		return mode === '/' ? '/' : t.folder;
	}

	private rootFor(t: FilesTarget): vscode.Uri {
		return this.uriFor(t.machine, this.rootPath(t));
	}

	private uriFor(machine: string | null, path: string): vscode.Uri {
		return fileUri(machine, path, this.store.sandboxList);
	}

	/**
	 * A new root: a card's folder here is watched; anything else (a machine's files, `/`, or Places'
	 * folders, null: too big or too many to watch) is listed again every 10 s while shown.
	 */
	private useRoot(root: vscode.Uri | null): void {
		if (this.listing && this.root?.toString() === root?.toString()) {
			return;
		}
		this.root = root;
		this.watcher?.dispose();
		this.watcher = undefined;
		this.listing = true;
		if (root?.scheme === 'file' && this.rootMode === 'cwd') {
			this.watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(root, '**'));
			const soon = () => {
				clearTimeout(this.pending);
				this.pending = setTimeout(() => this.refresh(), 300);
			};
			this.watcher.onDidCreate(soon);
			this.watcher.onDidDelete(soon);
		}
		this.schedule();
		void vscode.commands.executeCommand('setContext', 'devcSidebar.filesLocal', root?.scheme === 'file');
	}

	private schedule(): void {
		clearInterval(this.relist);
		this.relist = undefined;
		if (this.listing && !this.watcher && this.tree?.visible) {
			this.relist = setInterval(() => this.refresh(), RELIST_MS);
		}
	}

	/** The view's description and the title buttons' context. */
	private update(): void {
		const follow = this.following;
		void vscode.commands.executeCommand('setContext', 'devcSidebar.filesFollow', follow);
		void vscode.commands.executeCommand('setContext', 'devcSidebar.hasFilesTarget', this.target !== null);
		void vscode.commands.executeCommand('setContext', 'devcSidebar.filesPlaces', this.rootMode === 'places');
		if (!this.target) {
			this.root = null;
			this.places = [];
			this.listing = false;
			this.watcher?.dispose();
			this.watcher = undefined;
		}
		if (this.tree) {
			const t = this.target;
			// Where it starts is the Repos header's radio, pinned the title bar's icon.
			this.tree.description = t ? `${t.name} · ${t.machine ?? 'this computer'}` : undefined;
			this.tree.message = undefined;
		}
	}
}
