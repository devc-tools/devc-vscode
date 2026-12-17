// Messages between the extension and the Repos webview. Imported by both bundles: types only.

export type AgentState = 'blocked' | 'done' | 'working' | 'idle';
export type Grouping = 'none' | 'machine' | 'repo';
/** `all`: every terminal's card; `workspace`: only those related to this window's workspace folders. */
export type Scope = 'all' | 'workspace';
/** Where the Files view starts on the card's machine: the card's folder, `/` or `/workspaces`. */
export type FilesRoot = 'cwd' | '/' | '/workspaces';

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
	/** "repo · branch · machine", parts left out when empty */
	sub: string;
	/** git top, or the terminals' folder outside a repo; null for Other terminals (no folder) */
	folder: string | null;
	/** `primary`: the main checkout (not a linked worktree), which New Worktree is offered on */
	git: { branch: string | null; ahead: number; behind: number; changes: number; primary: boolean } | null;
	top: { status: AgentState; count: number } | null;
	rows: RowView[];
}

export interface BoxView {
	key: string;
	name: string | null;
	kind: 'all' | 'machine' | 'host' | 'repo' | 'other';
	cards: CardView[];
}

export interface ViewState {
	group: Grouping;
	scope: Scope;
	/** whether the window has a folder on this computer open */
	hasWorkspace: boolean;
	/** box keys folded */
	folded: string[];
	boxes: BoxView[];
	/** machines herdr-core can't reach: name → why */
	away: Record<string, string>;
	/** The card last clicked, or whose terminal tab was focused. */
	activeKey: string | null;
	filesRoot: FilesRoot;
}

export type ToView =
	| { type: 'state'; state: ViewState }
	| { type: 'error'; message: string | null };

export type FromView =
	| { type: 'ready' }
	| { type: 'openRow'; address: string }
	| { type: 'openCard'; key: string }
	| { type: 'endRow'; address: string }
	| { type: 'newTerminal'; key: string }
	| { type: 'newWorktree'; key: string }
	| { type: 'setGroup'; group: Grouping }
	| { type: 'setScope'; scope: Scope }
	| { type: 'setFilesRoot'; root: FilesRoot }
	| { type: 'toggleBox'; key: string };
