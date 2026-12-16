// Terminals → rows → repo cards → boxes, as devc web's sidebar ranks them (`lib/sidebar.js`
// `cardRank`) and as the Herdr app's devc-sidebar mod builds them from herdr-core data alone
// (herdr-app/mods/devc-sidebar/main.js at 8e804b9; maintained separately). Pure, no `vscode` import.

import { normalizeRemote } from './git';
import type { HcTerminal } from './hc';
import type { AgentState, BoxView, CardView, Grouping, RowView } from './protocol';

export const STATUS_ORDER: readonly AgentState[] = ['blocked', 'done', 'working', 'idle'];

/** What git said about a folder; null: not in a repo. */
export interface GitInfo {
	/** JSON [machine, common git dir]: a worktree has its main checkout's. */
	repoKey: string;
	/** The repo's name, from its common git dir. */
	name: string;
	top: string;
	/** The absolute common git dir. */
	common: string;
	linked: boolean;
	branch: string | null;
	ahead: number;
	behind: number;
	changes: number;
	/** Remote URLs, normalized (`github.com/o/r`), sorted. */
	remotes: string[];
}

export interface Row {
	address: string;
	machine: string | null;
	folder: string;
	label: string;
	program: string | null;
	agent: { app: string | null; state: AgentState; since: number | null; msg: string | null } | null;
	created: number;
}

export interface Card {
	key: string;
	machine: string | null;
	name: string;
	folder: string | null;
	git: GitInfo | null;
	rows: Row[];
	rank: number;
	changed: number;
}

/** `devc-sbx-acme/t7` → `devc-sbx-acme`; `t7` → null (this computer). */
export function machineOf(address: string): string | null {
	const slash = address.lastIndexOf('/');
	return slash > 0 ? address.slice(0, slash) : null;
}

export const basename = (path: string): string => path.replace(/\/+$/, '').split('/').pop() || '/';

/** The key a folder's git answer is kept under. */
export const folderKey = (machine: string | null, folder: string): string => JSON.stringify([machine, folder]);

// The Herdr app's title rule: drop leading status glyphs.
const clean = (s: string | null | undefined): string =>
	(s ?? '').replace(/^(?:\[ [!.] \] |[✋⏳]️?(?=\s)|(?!(?:\p{Emoji}️|[#*]⃣))[^\p{L}\p{N}\p{Ps}\p{Pi}\p{Emoji_Presentation}])+/u, '').trim();

export function agentState(word: string | undefined): AgentState {
	return (STATUS_ORDER as readonly string[]).includes(word ?? '') ? word as AgentState : 'idle';
}

export function toRow(t: HcTerminal): Row {
	const title = clean(t.title);
	const program = t.foreground?.name ?? null;
	const local = t.address.slice(t.address.lastIndexOf('/') + 1);
	const label = t.name || (title && title !== local && !/^t\d+[a-z]*$/.test(title) ? title : '') || program || t.address;
	return {
		address: t.address,
		machine: machineOf(t.address),
		folder: t.foreground?.cwd || t.cwd,
		label,
		program,
		agent: t.status
			? { app: t.status.app ?? null, state: agentState(t.status.state), since: t.status_ms ?? null, msg: t.status.msg ?? null }
			: null,
		created: t.created_ms ?? 0,
	};
}

const weight = (r: Row): number => r.agent ? STATUS_ORDER.indexOf(r.agent.state) : STATUS_ORDER.length;

/** Agents by urgency, the one that changed last first; then other terminals, oldest first. */
export function compareRows(a: Row, b: Row): number {
	return (weight(a) - weight(b))
		|| (a.agent && b.agent ? (b.agent.since ?? 0) - (a.agent.since ?? 0) : 0)
		|| (a.created - b.created)
		|| a.address.localeCompare(b.address);
}

/** devc web's `cardRank` without tiles: its most urgent agent, else 4 with work to commit or push, else 5. */
export function cardRank(rows: readonly Row[], git: GitInfo | null): number {
	const top = Math.min(STATUS_ORDER.length, ...rows.map(weight));
	if (top < STATUS_ORDER.length) {
		return top;
	}
	return STATUS_ORDER.length + (git && (git.changes > 0 || git.ahead > 0) ? 0 : 1);
}

function changedAt(rows: readonly Row[]): number {
	const agents = rows.filter((r) => r.agent).map((r) => r.agent!.since ?? 0);
	return agents.length ? Math.max(...agents) : Math.max(0, ...rows.map((r) => r.created));
}

export const byUrgency = (a: Card, b: Card): number =>
	(a.rank - b.rank) || (b.changed - a.changed) || a.key.localeCompare(b.key);

/**
 * A card per `[machine, git top]`; rows whose folder is not in a repo (or not read yet) share an
 * Other terminals card per machine. `git` holds answers by {@link folderKey}. Each of `workspace`
 * (this computer's folders) in a repo with no terminal gets an empty card.
 */
export function buildCards(rows: readonly Row[], git: ReadonlyMap<string, GitInfo | null>, workspace: readonly string[] = []): Card[] {
	const byKey = new Map<string, Card>();
	const cardFor = (machine: string | null, g: GitInfo | null): Card => {
		const key = JSON.stringify([machine, g ? g.top : null]);
		let card = byKey.get(key);
		if (!card) {
			card = { key, machine, name: g ? basename(g.top) : 'Other terminals', folder: g ? g.top : null, git: g, rows: [], rank: 0, changed: 0 };
			byKey.set(key, card);
		}
		return card;
	};
	for (const r of rows) {
		cardFor(r.machine, git.get(folderKey(r.machine, r.folder)) ?? null).rows.push(r);
	}
	for (const folder of workspace) {
		const g = git.get(folderKey(null, folder));
		if (g) {
			cardFor(null, g);
		}
	}
	const cards = [...byKey.values()];
	for (const c of cards) {
		c.rows.sort(compareRows);
		c.rank = cardRank(c.rows, c.git);
		c.changed = changedAt(c.rows);
	}
	return cards.sort(byUrgency);
}

const isWithin = (path: string, dir: string): boolean => {
	const d = dir.replace(/\/+$/, '');
	return path === d || path.startsWith(`${d}/`) || (d === '' && path.startsWith('/'));
};

/**
 * The cards related to the workspace folders (`folders`, paths on this computer; `git` their
 * answers by {@link folderKey}): on this computer, a card in, around or under a folder, or a
 * worktree of a folder's repo; on any machine, a checkout sharing a remote URL with a folder's
 * repo, or whose remote is a folder's repo by path. Other terminals cards keep only this
 * computer's rows inside a folder.
 */
export function relatedToWorkspace(cards: readonly Card[], folders: readonly string[], git: ReadonlyMap<string, GitInfo | null>): Card[] {
	const repos = folders.map((f) => git.get(folderKey(null, f))).filter((g): g is GitInfo => !!g);
	const repoKeys = new Set(repos.map((g) => g.repoKey));
	const remotes = new Set(repos.flatMap((g) => g.remotes));
	const paths = new Set(repos.flatMap((g) => [normalizeRemote(g.top), normalizeRemote(g.common)]));
	const inFolders = (path: string) => folders.some((f) => isWithin(path, f));
	const out: Card[] = [];
	for (const c of cards) {
		if (!c.git) {
			const rows = c.machine === null ? c.rows.filter((r) => inFolders(r.folder)) : [];
			if (rows.length) {
				out.push(rows.length === c.rows.length ? c : { ...c, rows, rank: cardRank(rows, null), changed: changedAt(rows) });
			}
			continue;
		}
		const g = c.git;
		const related = (c.machine === null && folders.some((f) => isWithin(g.top, f) || isWithin(f, g.top)))
			|| repoKeys.has(g.repoKey)
			|| g.remotes.some((u) => remotes.has(u) || paths.has(u));
		if (related) {
			out.push(c);
		}
	}
	return out.sort(byUrgency);
}

export function topStatus(rows: readonly Row[]): { status: AgentState; count: number } | null {
	for (const status of STATUS_ORDER) {
		const count = rows.filter((r) => r.agent?.state === status).length;
		if (count) {
			return { status, count };
		}
	}
	return null;
}

function cardView(c: Card, showMachine: boolean): CardView {
	const g = c.git;
	const sub = [g && g.name !== c.name ? g.name : null, g?.branch, showMachine && c.machine ? c.machine : null]
		.filter(Boolean).join(' · ');
	return {
		key: c.key,
		machine: c.machine,
		name: c.name,
		sub,
		folder: c.folder,
		git: g ? { branch: g.branch, ahead: g.ahead, behind: g.behind, changes: g.changes } : null,
		top: topStatus(c.rows),
		rows: c.rows.map((r): RowView => ({ address: r.address, label: r.label, agent: r.agent, program: r.program })),
	};
}

/**
 * Boxes for a grouping, each in the order of its most urgent card: `none` one box; `machine` a box
 * per machine with this computer last; `repo` a box per repo (worktrees together), Other terminals
 * boxed per machine.
 */
export function buildBoxes(cards: readonly Card[], group: Grouping): BoxView[] {
	const machines = new Set(cards.map((c) => c.machine));
	if (group === 'none') {
		return [{ key: 'all', name: null, kind: 'all', cards: cards.map((c) => cardView(c, machines.size > 1)) }];
	}
	const boxes = new Map<string, { key: string; name: string; kind: BoxView['kind']; cards: Card[] }>();
	for (const c of cards) {
		const box = group === 'machine'
			? (c.machine ? { key: `m:${c.machine}`, name: c.machine, kind: 'machine' as const } : { key: 'm:', name: 'This computer', kind: 'host' as const })
			: c.git
				? { key: `r:${c.git.repoKey}`, name: c.git.name, kind: 'repo' as const }
				: { key: `o:${c.machine ?? ''}`, name: c.machine ? `Other terminals · ${c.machine}` : 'Other terminals', kind: 'other' as const };
		if (!boxes.has(box.key)) {
			boxes.set(box.key, { ...box, cards: [] });
		}
		boxes.get(box.key)!.cards.push(c);
	}
	const list = [...boxes.values()].sort((a, b) =>
		(group === 'machine' ? Number(a.kind === 'host') - Number(b.kind === 'host') : 0) || byUrgency(a.cards[0], b.cards[0]));
	return list.map((b) => ({
		key: b.key,
		name: b.name,
		kind: b.kind,
		cards: b.cards.map((c) => cardView(c, group !== 'machine' && machines.size > 1)),
	}));
}
