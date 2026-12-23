// Terminals → rows → repo cards → boxes, as devc web's sidebar ranks them (`lib/sidebar.js`
// `cardRank`) and as the Herdr app's devc-sidebar mod builds them from herdr-core data alone
// (herdr-app/mods/devc-sidebar/main.js at 8e804b9; maintained separately). Pure, no `vscode` import.

import { normalizeRemote } from './git';
import type { HcTerminal } from './hc';
import type { AgentState, BoxView, CardView, Grouping, IdleItemView, IdleRepoView, IdleView, LabelPart, RowView } from './protocol';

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

/** `/a/b` → `/a`; `/a` → `/`; `/` → null. */
export function parentOf(path: string): string | null {
	const p = path.replace(/\/+$/, '');
	const slash = p.lastIndexOf('/');
	return slash < 0 || p === '' ? null : slash === 0 ? '/' : p.slice(0, slash);
}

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
 * A card per `[machine, git top]`; a row whose folder is not in a repo (or not read yet) gets a
 * folder card per `[machine, folder]` (a terminal with no folder at all: Other terminals). `git`
 * holds answers by {@link folderKey}. Each of `workspace` (this computer's folders) in a repo with
 * no terminal gets an empty card.
 */
export function buildCards(rows: readonly Row[], git: ReadonlyMap<string, GitInfo | null>, workspace: readonly string[] = []): Card[] {
	const byKey = new Map<string, Card>();
	const cardFor = (machine: string | null, g: GitInfo | null, folder = ''): Card => {
		const top = g ? g.top : folder || null;
		const key = JSON.stringify([machine, top]);
		let card = byKey.get(key);
		if (!card) {
			card = { key, machine, name: top ? basename(top) : 'Other terminals', folder: top, git: g, rows: [], rank: 0, changed: 0 };
			byKey.set(key, card);
		}
		return card;
	};
	for (const r of rows) {
		cardFor(r.machine, git.get(folderKey(r.machine, r.folder)) ?? null, r.folder).rows.push(r);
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

/** A devc-sbx sandbox as `devc-sbx ls --json` lists it: its name and home (absolute real paths). */
export interface Sandbox {
	name: string;
	home: string;
	/** The home's `mount/`. */
	folder: string;
	/** `host`: `mount/` is the workspace, at /workspaces; `volume`: `mount/` is at /host. */
	mode: 'host' | 'volume' | null;
}

/** `devc-sbx ls --json`'s sandboxes (version 1); anything else, or an older record, is left out. */
export function parseSandboxes(text: string): Sandbox[] {
	let doc: unknown;
	try {
		doc = JSON.parse(text);
	} catch {
		return [];
	}
	const d = doc as { version?: unknown; sandboxes?: unknown } | null;
	if (!d || d.version !== 1 || !Array.isArray(d.sandboxes)) {
		return [];
	}
	return d.sandboxes.flatMap((s: unknown) => {
		const r = s as Record<string, unknown> | null;
		return r && typeof r.name === 'string' && r.name && typeof r.home === 'string' && r.home.startsWith('/')
			&& typeof r.folder === 'string' && r.folder.startsWith('/')
			? [{ name: r.name, home: r.home, folder: r.folder, mode: r.mode === 'host' || r.mode === 'volume' ? r.mode : null }]
			: [];
	});
}

/** A sandbox's herdr-core machine, as devc-sbx adds it. */
export const sandboxMachine = (name: string): string => `devc-sbx-${name}`;

/** Where a sandbox mounts its home's `mount/`: the workspace (`--host`) or /host (`--volume`). */
export const SANDBOX_MOUNT = { host: '/workspaces', volume: '/host' } as const;

/**
 * The path on this computer that `path` on `machine` is: itself on this computer (null); on a
 * sandbox, under the folder it mounts from here, else null. Assumes devc-sbx's default targets: a
 * sandbox with its own `workspace.target` maps wrongly, so the caller checks the path exists.
 */
export function localPathOf(machine: string | null, path: string, sandboxes: readonly Sandbox[]): string | null {
	if (machine === null) {
		return path;
	}
	const s = sandboxes.find((x) => sandboxMachine(x.name) === machine);
	if (!s?.mode) {
		return null;
	}
	const mount = SANDBOX_MOUNT[s.mode];
	if (!isWithin(path, mount)) {
		return null;
	}
	return s.folder.replace(/\/+$/, '') + path.replace(/\/+$/, '').slice(mount.length);
}

/**
 * The machines of the sandboxes a workspace folder belongs to: a folder that is a sandbox's home,
 * inside it (its `mount/` included) or holds it. A folder below `mount/` (one repo) does not take
 * the whole sandbox; its checkouts there match by remote.
 */
export function workspaceSandboxMachines(folders: readonly string[], sandboxes: readonly Sandbox[]): Set<string> {
	const out = new Set<string>();
	for (const s of sandboxes) {
		const mount = s.folder.replace(/\/+$/, '');
		if (folders.some((f) => isWithin(s.home, f) || (isWithin(f, s.home) && !(isWithin(f, mount) && f.replace(/\/+$/, '') !== mount)))) {
			out.add(sandboxMachine(s.name));
		}
	}
	return out;
}

/**
 * The cards related to the workspace folders (`folders`, paths on this computer; `git` their
 * answers by {@link folderKey}): on this computer, a card in, around or under a folder, or a
 * worktree of a folder's repo; on any machine, a checkout sharing a remote URL with a folder's
 * repo, or whose remote is a folder's repo by path; every card on one of `machines` (the
 * workspace's sandboxes, {@link workspaceSandboxMachines}). A card outside any repo (a folder
 * card, or Other terminals) keeps only this computer's rows inside a folder, or all of a workspace
 * sandbox's.
 */
export function relatedToWorkspace(cards: readonly Card[], folders: readonly string[], git: ReadonlyMap<string, GitInfo | null>, machines: ReadonlySet<string> = new Set()): Card[] {
	const repos = folders.map((f) => git.get(folderKey(null, f))).filter((g): g is GitInfo => !!g);
	const repoKeys = new Set(repos.map((g) => g.repoKey));
	const remotes = new Set(repos.flatMap((g) => g.remotes));
	const paths = new Set(repos.flatMap((g) => [normalizeRemote(g.top), normalizeRemote(g.common)]));
	const inFolders = (path: string) => folders.some((f) => isWithin(path, f));
	const out: Card[] = [];
	for (const c of cards) {
		if (c.machine !== null && machines.has(c.machine)) {
			out.push(c);
			continue;
		}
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

/** A card's label after its name: repo (a worktree's), branch, where, machine; empty ones left out. */
function labelParts(repo: string | null, branch: string | null, where: string | null = null, machine: string | null = null): LabelPart[] {
	const parts: LabelPart[] = [];
	for (const [text, kind] of [[repo, 'repo'], [branch, 'branch'], [where, 'where'], [machine, 'machine']] as const) {
		if (text) {
			parts.push({ text, kind });
		}
	}
	return parts;
}

/** `inRepoBox`: the card sits in its repo's box, which already names the repo. */
function cardView(c: Card, showMachine: boolean, inRepoBox = false): CardView {
	const g = c.git;
	// A folder card says where its folder is.
	const parent = !g && c.folder ? parentOf(c.folder) : null;
	const where = parent === '/' ? null : parent;
	const sub = labelParts(g && !inRepoBox && g.name !== c.name ? g.name : null, g?.branch ?? null, where, showMachine ? c.machine : null);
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
 * per machine with this computer last; `repo` a box per repo (worktrees together), folder cards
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
				: { key: `o:${c.machine ?? ''}`, name: c.machine ? `Folders · ${c.machine}` : 'Folders', kind: 'other' as const };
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
		cards: b.cards.map((c) => cardView(c, group !== 'machine' && machines.size > 1, b.kind === 'repo')),
	}));
}

/** A checkout found under a machine's /workspaces. */
export interface Found {
	folder: string;
	/** A worktree's main checkout (from its `.git` file's gitdir); null for a main checkout. */
	main: string | null;
	/** Its HEAD's branch; `detached` (as cards say) when not on one; null when unread. */
	branch: string | null;
}

/** The machines Sandboxes looks on: devc's containers and sandboxes. */
export const discoverable = (machine: string): boolean => machine.startsWith('devc-');

/**
 * Lists checkouts under /workspaces, at most 3 deep (node_modules skipped), each with its HEAD:
 * `d<TAB><.git><TAB><TAB><HEAD>` for a main checkout, `f<TAB><.git><TAB><gitdir><TAB><HEAD>` for a
 * worktree (a relative gitdir is from the worktree's folder). POSIX sh and find.
 */
export const DISCOVER_SCRIPT = `find /workspaces -maxdepth 3 \\( -name node_modules -prune \\) -o \\( -name .git -prune -print \\) 2>/dev/null |
while IFS= read -r p; do
  h=
  if [ -d "$p" ]; then IFS= read -r h < "$p/HEAD"; printf 'd\\t%s\\t\\t%s\\n' "$p" "$h"
  elif [ -f "$p" ]; then
    IFS= read -r l < "$p"; g=\${l#gitdir: }
    h=$(cd "\${p%/.git}" && IFS= read -r x < "$g/HEAD" && printf '%s' "$x")
    printf 'f\\t%s\\t%s\\t%s\\n' "$p" "$g" "$h"
  fi
done 2>/dev/null`;

/** `rel` from `base` (both POSIX; an absolute `rel` as is), `.` and `..` resolved. */
export function resolvePath(base: string, rel: string): string {
	const parts: string[] = [];
	for (const p of (rel.startsWith('/') ? rel : `${base}/${rel}`).split('/')) {
		if (p === '..') {
			parts.pop();
		} else if (p && p !== '.') {
			parts.push(p);
		}
	}
	return `/${parts.join('/')}`;
}

/** A HEAD file's line: its branch, `detached` for a commit, null when empty. */
export function headBranch(head: string | undefined): string | null {
	const h = head?.trim();
	if (!h) {
		return null;
	}
	return h.startsWith('ref: refs/heads/') ? h.slice(16) : h.startsWith('ref: ') ? h.slice(5) : 'detached';
}

/** {@link DISCOVER_SCRIPT}'s output. */
export function parseFound(out: string): Found[] {
	const found: Found[] = [];
	for (const line of out.split('\n')) {
		const [kind, git, gitdir, head] = line.split('\t');
		if (!git?.endsWith('/.git') || (kind !== 'd' && kind !== 'f')) {
			continue;
		}
		const folder = git.slice(0, -5);
		const dir = kind === 'f' && gitdir ? resolvePath(folder, gitdir) : '';
		const at = dir.indexOf('/.git/worktrees/');
		found.push({ folder, main: at > 0 ? dir.slice(0, at) : null, branch: headBranch(head) });
	}
	return found;
}

/** Where Sandboxes looks for checkouts. */
export const WORKSPACES = '/workspaces';

/**
 * Sandboxes on each machine: every found checkout, a tree per repo (by its main checkout's folder):
 * the main checkout, if found, heads it, its worktrees under it by folder name. Repos by name, then
 * folder. Each is labeled by folder and branch (the tree names the repo), the card that is for it
 * if any (in use), and its git counts once read (by folderKey). A machine with none lists
 * /workspaces itself until a card is for it.
 */
export function idleRepos(found: ReadonlyMap<string, readonly Found[]>, cards: readonly Card[], machines?: ReadonlySet<string>,
	git: ReadonlyMap<string, { ahead: number; behind: number; changes: number }> = new Map()): IdleView[] {
	const out: IdleView[] = [];
	for (const [machine, list] of [...found].sort(([a], [b]) => a.localeCompare(b))) {
		if (machines && !machines.has(machine)) {
			continue;
		}
		const used = new Map(cards.filter((c) => c.machine === machine && c.folder).map((c) => [c.folder!, c.key]));
		const byRepo = new Map<string, IdleRepoView>();
		for (const f of list) {
			const top = f.main ?? f.folder;
			const repo = byRepo.get(top) ?? { repo: basename(top), folder: top, main: null, worktrees: [] };
			byRepo.set(top, repo);
			const item: IdleItemView = {
				name: basename(f.folder), folder: f.folder, sub: labelParts(null, f.branch),
				card: used.get(f.folder) ?? null, git: git.get(folderKey(machine, f.folder)) ?? null,
			};
			if (f.main) {
				repo.worktrees.push(item);
			} else {
				repo.main = item;
			}
		}
		const repos = [...byRepo.values()].sort((a, b) => a.repo.localeCompare(b.repo) || a.folder.localeCompare(b.folder));
		for (const r of repos) {
			r.worktrees.sort((a, b) => a.name.localeCompare(b.name) || a.folder.localeCompare(b.folder));
		}
		// Nothing under /workspaces (a new volume sandbox): /workspaces itself, until a card is for
		// it, so the machine has a + for its first shell.
		if (!repos.length && !used.has(WORKSPACES)) {
			repos.push({
				repo: WORKSPACES, folder: WORKSPACES, workspaces: true, worktrees: [],
				main: { name: WORKSPACES, folder: WORKSPACES, sub: [], card: null, git: null },
			});
		}
		if (repos.length) {
			out.push({ machine, repos });
		}
	}
	return out;
}

/**
 * Files' places on This computer: the folders of its cards that have terminals, a folder inside
 * another one listed left out (its tree is under that one), by path.
 */
export function sessionFolders(cards: readonly Card[]): string[] {
	const folders = [...new Set(cards.filter((c) => c.machine === null && c.folder && c.rows.length).map((c) => c.folder!.replace(/\/+$/, '') || '/'))].sort();
	return folders.filter((f) => !folders.some((o) => o !== f && isWithin(f, o)));
}

/** `path` with the home folder written `~`. */
export function tildePath(path: string, home: string): string {
	const h = home.replace(/\/+$/, '');
	return h && isWithin(path, h) ? `~${path.slice(h.length)}` : path;
}
