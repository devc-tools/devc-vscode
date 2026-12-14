// Messages between the extension and the Repos webview. Imported by both bundles: types only.

export type AgentState = 'blocked' | 'done' | 'working' | 'idle';
export type Grouping = 'none' | 'machine' | 'repo';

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
	/** git top, or null for Other terminals */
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

export interface ViewState {
	group: Grouping;
	/** box keys folded */
	folded: string[];
	boxes: BoxView[];
	/** machines herdr-core can't reach: name → why */
	away: Record<string, string>;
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
	| { type: 'setGroup'; group: Grouping }
	| { type: 'toggleBox'; key: string };
