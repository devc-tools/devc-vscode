// Messages between the extension and the Repos webview. Imported by both bundles: types only.

export type AgentState = 'blocked' | 'done' | 'working' | 'idle';
export type Grouping = 'none' | 'machine' | 'repo';
/** `all`: every terminal's card; `workspace`: only those related to this window's workspace folders. */
export type Scope = 'all' | 'workspace';
/**
 * Where the Files view starts on the card's machine: the card's folder, `/`, or Places (a machine's
 * ~, /host and /workspaces; This computer's folders with terminals).
 */
export type FilesRoot = 'cwd' | '/' | 'places';

/** A piece of a card's label after its name; a branch is drawn with a branch icon. */
export interface LabelPart {
	text: string;
	kind: 'repo' | 'branch' | 'where' | 'machine';
}

export interface RowView {
	address: string;
	label: string;
	agent: { app: string | null; state: AgentState; since: number | null; msg: string | null } | null;
	/** foreground.name */
	program: string | null;
}

export interface CardView {
	/** JSON [machine, top] */
	key: string;
	machine: string | null;
	name: string;
	/** After the name: repo (a worktree's) · branch · where · machine, empty parts left out */
	sub: LabelPart[];
	/** git top, or the terminals' folder outside a repo; null for Other terminals (no folder) */
	folder: string | null;
	git: { branch: string | null; ahead: number; behind: number; changes: number } | null;
	top: { status: AgentState; count: number } | null;
	rows: RowView[];
}

export interface BoxView {
	key: string;
	name: string | null;
	kind: 'all' | 'machine' | 'host' | 'repo' | 'other';
	cards: CardView[];
}

/** A checkout under a devc machine's /workspaces: what Sandboxes lists, labeled by folder and branch. */
export interface IdleItemView {
	/** Its folder's name. */
	name: string;
	folder: string;
	sub: LabelPart[];
	/** The key of the card for its folder (in use), or null. */
	card: string | null;
	/** Its git counts, once read (only while Sandboxes is open). */
	git: { ahead: number; behind: number; changes: number } | null;
}

/** A repo in Sandboxes: its main checkout (when found) heads it, its worktrees under it. */
export interface IdleRepoView {
	/** The main checkout's folder name. */
	repo: string;
	/** The main checkout's folder: the repo's key. */
	folder: string;
	main: IdleItemView | null;
	worktrees: IdleItemView[];
	/** /workspaces itself, not a repo: a sandbox with nothing there yet. Offers + only. */
	workspaces?: true;
}

/** The key in `idleOpen` of a Sandboxes repo whose worktrees show (folded by default). */
export const idleRepoKey = (machine: string, folder: string): string => `${machine}:${folder}`;

export interface IdleView {
	machine: string;
	repos: IdleRepoView[];
}

export interface ViewState {
	group: Grouping;
	/** For machines' cards; This computer has its own (`hostScope`). */
	scope: Scope;
	hostScope: Scope;
	/** This computer's cards: by repo under the repo grouping, else one plain box. */
	host: BoxView[];
	/** Sandboxes, per machine (devc machines' /workspaces). */
	idle: IdleView[];
	/** What is open in Sandboxes: `*` for the section, `<machine>/<main folder>` for a repo's worktrees. */
	idleOpen: string[];
	/** whether the window has a folder on this computer open */
	hasWorkspace: boolean;
	/** box keys folded */
	folded: string[];
	/** Machines' cards (never This computer's). */
	boxes: BoxView[];
	/** machines herdr-core can't reach: name → why */
	away: Record<string, string>;
	/** The card last clicked, or whose terminal tab was focused. */
	activeKey: string | null;
	filesRoot: FilesRoot;
}

/** A past Claude session in a card's history drawer. */
export interface SessionView {
	id: string;
	title: string;
	/** The folder it started in. */
	cwd: string;
	/** Last activity, epoch ms. */
	updated: number;
	/** The terminal (its address) a live Claude process has it open in, if one of ours. */
	address: string | null;
}

export type ToView =
	| { type: 'state'; state: ViewState }
	/** A folder's past sessions, as `listSessions` asked; `error` when they couldn't be read. */
	| { type: 'sessions'; machine: string | null; folder: string; sessions: SessionView[]; error: string | null }
	| { type: 'error'; message: string | null };

export type FromView =
	| { type: 'ready' }
	| { type: 'openRow'; address: string }
	/** A card's history drawer, opened: list the folder's past Claude sessions. */
	| { type: 'listSessions'; machine: string | null; folder: string }
	/** A listed session, clicked: its terminal if it runs in one, else resumed in a new one. */
	| { type: 'resumeSession'; machine: string | null; folder: string; id: string }
	| { type: 'openCard'; key: string }
	| { type: 'endRow'; address: string }
	| { type: 'newTerminal'; key: string }
	| { type: 'newWorktree'; key: string }
	| { type: 'setGroup'; group: Grouping }
	| { type: 'setScope'; scope: Scope }
	| { type: 'setHostScope'; scope: Scope }
	| { type: 'toggleIdle'; key: string }
	/** A card's git mark, clicked: ↑ push, ↓ pull, ● its changes in a diff. */
	| { type: 'git'; key: string; action: 'push' | 'pull' | 'changes' }
	/** A Sandboxes checkout's git mark, clicked. */
	| { type: 'idleGit'; machine: string; folder: string; action: 'push' | 'pull' | 'changes' }
	| { type: 'newIdleTerminal'; machine: string; folder: string }
	| { type: 'newIdleWorktree'; machine: string; folder: string }
	| { type: 'setFilesRoot'; root: FilesRoot }
	| { type: 'toggleBox'; key: string };
