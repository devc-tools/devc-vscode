// The Repos page: devc web's In use cards, drawn from the ViewState the extension sends. A header
// with the grouping toggle (List / By machine / By repo), then boxes of repo cards. A card's head
// (name, worktree's repo · branch · machine, git mark) opens its most urgent row
// (an empty card only becomes active); a row opens its terminal. Hovered, a card offers + (new terminal there) and, on a main checkout, a
// new worktree; a row a
// trash can (end it). Under the header, the Files radio: where the Files view starts. The active
// card (last clicked, its terminal focused, or holding the active tab's file) is outlined.

import { agentMarkPaths, markForApp } from '../agentMarks';
import { type BoxView, type CardView, type FilesRoot, type FromView, type Grouping, type IdleItemView, type IdleRepoView, type IdleView, idleRepoKey, type LabelPart, type RowView, type Scope, type SessionView, type ToView, type ViewState } from '../protocol';

declare function acquireVsCodeApi(): { postMessage(msg: FromView): void };
const vscode = acquireVsCodeApi();
const send = (msg: FromView): void => vscode.postMessage(msg);

const SVG_NS = 'http://www.w3.org/2000/svg';
const STATUS_LABEL = { blocked: 'Needs you', done: 'Done', working: 'Working', idle: 'Idle' } as const;

// 16×16 stroke icons, as devc web's sidebar header draws them.
const ICONS: Record<string, string[]> = {
	list: ['M2.5 4h11M2.5 8h11M2.5 12h11'],
	machine: ['M8 2.5l5 2.75v5.5L8 13.5l-5-2.75v-5.5zM3 5.25L8 8l5-2.75M8 8v5.5'],
	repo: ['M5 5v6M11 6.5c0 2.5-6 2-6 4.5M6.5 3.5a1.5 1.5 0 1 1-3 0a1.5 1.5 0 1 1 3 0M6.5 12.5a1.5 1.5 0 1 1-3 0a1.5 1.5 0 1 1 3 0M12.5 5a1.5 1.5 0 1 1-3 0a1.5 1.5 0 1 1 3 0'],
	host: ['M2.5 3.5h11v7h-11zM6 13.5h4M8 10.5v3'],
	terminal: ['M2.5 3.5h11v9h-11zM5 6.5l2 1.5-2 1.5M8.5 10h2.5'],
	plus: ['M8 3.5v9M3.5 8h9'],
	// Past sessions: a clock.
	history: ['M8 2.5a5.5 5.5 0 1 1 0 11a5.5 5.5 0 1 1 0-11M8 5v3.2l2.2 1.3'],
	// Files radio: Root, the machine's / (a drive); Focused (stacked folders).
	drive: ['M2.5 9.5h11v3h-11zM2.5 9.5l2-6h7l2 6M10.5 11h1'],
	workspaces: ['M5 5.5a1 1 0 0 1 1-1h2l1 1h3.5a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1zM2.5 8v4.5a1 1 0 0 0 1 1H10'],
	// git branch: two commits on a line, a third branching off it.
	branch: ['M5 5v6M5 11c0-3 6-2.5 6-5.5M6.5 3.5a1.5 1.5 0 1 1-3 0a1.5 1.5 0 1 1 3 0M6.5 12.5a1.5 1.5 0 1 1-3 0a1.5 1.5 0 1 1 3 0M12.5 4a1.5 1.5 0 1 1-3 0a1.5 1.5 0 1 1 3 0'],
	worktree: ['M5 3.5v9M5 10c0-2.5 5-2 5-4.5M10 2.5v3M8.5 4h3M6.5 12.5a1.5 1.5 0 1 1-3 0a1.5 1.5 0 1 1 3 0'],
	trash: ['M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.7 8.5h5.6l.7-8.5M7 7v3.5M9 7v3.5'],
	chevron: ['M6 4l4 4-4 4'],
	// By repo's box: a folder with a branch inside, unlike the cards' branch icon.
	repoBox: ['M2.5 4.5a1 1 0 0 1 1-1h3l1.5 1.5h4.5a1 1 0 0 1 1 1v5.5a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1z', 'M6.5 7.2v3.3M6.5 10.3c0-1.6 3-1.3 3-2.8'],
	folder: ['M2.5 4.5a1 1 0 0 1 1-1h3l1.5 1.5h4.5a1 1 0 0 1 1 1v5.5a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1z'],
	files: ['M2.5 4.5a1 1 0 0 1 1-1h3l1.5 1.5h4.5a1 1 0 0 1 1 1v5.5a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1zM5.5 8.5h5M5.5 10.5h3'],
};

const FILES_ROOTS: { id: FilesRoot; icon: string; tip: string }[] = [
	{ id: 'cwd', icon: 'files', tip: 'Active' },
	{ id: 'places', icon: 'workspaces', tip: 'Focused' },
	{ id: '/', icon: 'drive', tip: 'Root' },
];

const GROUPINGS: { id: Grouping; icon: string; tip: string }[] = [
	{ id: 'none', icon: 'list', tip: 'List every repo together' },
	{ id: 'machine', icon: 'machine', tip: 'Group repos by machine' },
	{ id: 'repo', icon: 'repo', tip: 'Group each repo with its worktrees' },
];

type Child = Node | string | null | undefined | false;

function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
	const el = document.createElement(tag);
	for (const [k, v] of Object.entries(attrs)) {
		// Our own tooltip (see showTip): a native one never shows when the page redraws under it.
		el.setAttribute(k === 'title' ? 'data-tip' : k, v);
	}
	for (const c of children) {
		if (c) {
			el.append(c);
		}
	}
	return el;
}

function icon(name: string, cls = 'icon'): SVGSVGElement {
	const svg = document.createElementNS(SVG_NS, 'svg');
	svg.setAttribute('viewBox', '0 0 16 16');
	svg.setAttribute('class', cls);
	svg.setAttribute('aria-hidden', 'true');
	for (const d of ICONS[name] ?? []) {
		const p = document.createElementNS(SVG_NS, 'path');
		p.setAttribute('d', d);
		svg.append(p);
	}
	return svg;
}

/** The agent's mark (filled, 24×24) or a status dot, colored by its state. */
function agentMark(agent: RowView['agent']): Element {
	if (!agent) {
		return icon('terminal', 'icon mark shell');
	}
	const paths = agentMarkPaths(markForApp(agent.app));
	if (!paths) {
		return h('span', { class: `dot mark ${agent.state}` });
	}
	const svg = document.createElementNS(SVG_NS, 'svg');
	svg.setAttribute('viewBox', '0 0 24 24');
	svg.setAttribute('class', `agent mark ${agent.state}`);
	svg.setAttribute('aria-hidden', 'true');
	for (const d of paths) {
		const p = document.createElementNS(SVG_NS, 'path');
		p.setAttribute('d', d);
		p.setAttribute('fill-rule', 'evenodd');
		svg.append(p);
	}
	return svg;
}

function age(since: number | null): string {
	if (!since) {
		return '';
	}
	const m = Math.floor((Date.now() - since) / 60000);
	if (m < 1) {
		return '<1m';
	}
	if (m < 60) {
		return `${m}m`;
	}
	const hrs = Math.floor(m / 60);
	return hrs < 24 ? `${hrs}h` : `${Math.floor(hrs / 24)}d`;
}

/** devc web's git mark: ● N to commit, ↑N to push, ↓N to pull; nothing when clean. Each part acts. */
function gitMark(git: { ahead: number; behind: number; changes: number } | null, act: (action: 'push' | 'pull' | 'changes') => void): Element | null {
	if (!git || (git.changes === 0 && git.ahead === 0 && git.behind === 0)) {
		return null;
	}
	const s = (n: number) => (n === 1 ? '' : 's');
	const part = (cls: string, text: string, tip: string, action: 'push' | 'pull' | 'changes') => {
		const b = h('button', { type: 'button', class: `git-part ${cls}`, title: tip, 'aria-label': tip }, text);
		b.addEventListener('click', (e) => {
			e.stopPropagation();
			act(action);
		});
		return b;
	};
	return h('span', { class: 'git-mark' },
		git.changes ? part('changes', `● ${git.changes}`, `${git.changes} change${s(git.changes)} to commit: show the diff`, 'changes') : null,
		git.ahead ? part('ahead', `↑${git.ahead}`, `${git.ahead} commit${s(git.ahead)} to push: push`, 'push') : null,
		git.behind ? part('behind', `↓${git.behind}`, `${git.behind} commit${s(git.behind)} to pull: pull (fast-forward)`, 'pull') : null);
}

function iconButton(name: string, tip: string, onClick: () => void): HTMLButtonElement {
	const b = h('button', { type: 'button', class: 'icon-button', title: tip, 'aria-label': tip }, icon(name));
	b.addEventListener('click', (e) => {
		e.stopPropagation();
		onClick();
	});
	return b;
}

function rowEl(r: RowView): HTMLElement {
	const state = r.agent ? r.agent.state : 'shell';
	const tip = [r.label, r.agent ? `${r.agent.app ?? 'agent'}: ${STATUS_LABEL[r.agent.state]}` : r.program, r.agent?.msg, r.address]
		.filter(Boolean).join('\n');
	const el = h('div', { class: `row term ${state}`, role: 'button', tabindex: '0', title: tip },
		agentMark(r.agent),
		h('span', { class: 'label' }, r.label),
		iconButton('trash', `End ${r.label} (its program stops)`, () => send({ type: 'endRow', address: r.address })),
		r.agent && r.agent.state !== 'idle' ? h('span', { class: `state ${r.agent.state}` }, STATUS_LABEL[r.agent.state]) : null,
		h('span', { class: 'trail' }, r.agent ? age(r.agent.since) : ''));
	el.dataset.focusKey = r.address;
	const open = () => send({ type: 'openRow', address: r.address });
	el.addEventListener('click', open);
	el.addEventListener('keydown', (e) => {
		if (e.key === 'Enter' || e.key === ' ') {
			e.preventDefault();
			open();
		}
	});
	return el;
}

/**
 * A card's name, then its label's parts (repo · branch · where · machine), the branch with its icon.
 * A folder named for its branch shows the branch alone, as the name.
 */
function cardLabel(name: string, sub: readonly LabelPart[]): HTMLElement {
	const named = sub.find((p) => p.kind === 'branch' && p.text === name);
	if (named) {
		sub = sub.filter((p) => p !== named);
	}
	const parts: Child[] = [];
	for (const p of sub) {
		parts.push(p.kind === 'branch'
			? h('span', { class: 'part branch' }, icon('branch', 'icon branch-icon'), p.text)
			: h('span', { class: `part ${p.kind}` }, p.text));
	}
	return h('span', { class: 'label' },
		named ? h('span', { class: 'name branch' }, icon('branch', 'icon branch-icon'), name) : h('span', { class: 'name' }, name),
		parts.length ? h('span', { class: 'sub' }, ...parts) : null);
}

/** A folder's history drawer key: machine and folder. */
const historyKey = (machine: string | null, folder: string): string => JSON.stringify([machine, folder]);
/** The drawers open (by historyKey): this page's own, kept until it reloads. */
const historyOpen = new Set<string>();
/** Each folder's last listing (by historyKey); `loading` until the first answer comes. */
const sessionLists = new Map<string, { loading: boolean; sessions: SessionView[]; error: string | null }>();

/** The clock: opens (listing again) or closes the folder's history drawer. Shown while open. */
function historyButton(machine: string | null, folder: string, name: string): HTMLButtonElement {
	const key = historyKey(machine, folder);
	const open = historyOpen.has(key);
	const b = iconButton('history', open ? `Hide past Claude sessions in ${name}` : `Past Claude sessions in ${name}`, () => {
		if (historyOpen.delete(key)) {
			render();
			return;
		}
		historyOpen.add(key);
		const had = sessionLists.get(key);
		sessionLists.set(key, { loading: true, sessions: had?.sessions ?? [], error: null });
		send({ type: 'listSessions', machine, folder });
		render();
	});
	b.setAttribute('aria-pressed', String(open));
	if (open) {
		b.classList.add('on');
	}
	return b;
}

/** A folder's history drawer, when open: its past Claude sessions, newest first; a click resumes one. */
function historyDrawer(machine: string | null, folder: string): HTMLElement | null {
	const key = historyKey(machine, folder);
	if (!historyOpen.has(key)) {
		return null;
	}
	const listed = sessionLists.get(key);
	const note = (text: string) => h('div', { class: 'row history-note' }, h('span', { class: 'label' }, text));
	const rows = listed?.sessions.length
		? listed.sessions.map((x) => sessionRow(machine, folder, x))
		: [note(listed?.error ? `Couldn't list sessions: ${listed.error}` : listed?.loading ? 'Loading…' : 'No past Claude sessions')];
	return h('div', { class: 'history' }, ...rows);
}

function sessionRow(machine: string | null, folder: string, x: SessionView): HTMLElement {
	const when = new Date(x.updated).toLocaleString();
	const tip = [x.title, '', `Claude · ${when}`, x.cwd, x.id, x.address ? 'Running: click to open its terminal' : 'Click to resume'].join('\n');
	const el = h('div', { class: `row session${x.address ? ' running' : ''}`, role: 'button', tabindex: '0', title: tip },
		agentMark({ app: 'claude', state: x.address ? 'working' : 'idle', since: null, msg: null }),
		h('span', { class: 'label' }, x.title),
		x.address ? h('span', { class: 'state working' }, 'Running') : null,
		h('span', { class: 'trail' }, age(x.updated)));
	el.dataset.focusKey = `session:${x.id}`;
	const open = () => send(x.address ? { type: 'openRow', address: x.address } : { type: 'resumeSession', machine, folder, id: x.id });
	el.addEventListener('click', open);
	el.addEventListener('keydown', (e) => {
		if (e.key === 'Enter' || e.key === ' ') {
			e.preventDefault();
			open();
		}
	});
	return el;
}

function cardEl(c: CardView, active: boolean): HTMLElement {
	const idle = !c.top || c.top.status === 'idle';
	const empty = c.rows.length === 0;
	const tip = empty ? `${c.folder}\nNo terminals` : c.git ? c.folder ?? '' : `${c.folder ?? 'Terminals with no folder'}\nNot in a git repo`;
	const head = h('div', { class: `row card-head${idle ? ' idle' : ''}`, role: 'button', tabindex: '0', title: tip },
		cardLabel(c.name, c.sub),
		// Hover-only buttons go left of what always shows, so the git mark never moves.
		c.folder ? historyButton(c.machine, c.folder, c.name) : null,
		c.git ? iconButton('worktree', `New worktree of ${c.name}`, () => send({ type: 'newWorktree', key: c.key })) : null,
		iconButton('plus', c.folder ? `New terminal in ${c.name}` : 'New terminal', () => send({ type: 'newTerminal', key: c.key })),
		gitMark(c.git, (action) => send({ type: 'git', key: c.key, action })));
	head.dataset.focusKey = c.key;
	const open = () => send({ type: 'openCard', key: c.key });
	head.addEventListener('click', open);
	head.addEventListener('keydown', (e) => {
		if (e.key === 'Enter') {
			open();
		}
	});
	const card = h('section', { class: `card${c.git ? '' : ' other'}${empty ? ' empty-card' : ''}${active ? ' active' : ''}` }, head);
	for (const r of c.rows) {
		card.append(rowEl(r));
	}
	// Past sessions after the terminals, so opening it never moves them.
	const drawer = c.folder ? historyDrawer(c.machine, c.folder) : null;
	if (drawer) {
		card.append(drawer);
	}
	return card;
}

function boxEl(b: BoxView, folded: boolean, away: string | undefined, s: ViewState, extra: Child = null): HTMLElement {
	const cards = () => [...b.cards.map((c) => cardEl(c, c.key === s.activeKey)), extra];
	if (b.name === null) {
		return h('div', { class: 'box plain' }, ...cards());
	}
	const kindIcon = b.kind === 'host' ? 'host' : b.kind === 'repo' ? 'repoBox' : b.kind === 'other' ? 'folder' : 'machine';
	const head = h('div', { class: 'row box-head', role: 'button', tabindex: '0', 'aria-expanded': String(!folded), title: away ? `${b.name}: ${away}` : b.name },
		icon('chevron', 'icon chevron'),
		icon(kindIcon),
		h('span', { class: 'label' }, b.name),
		away ? h('span', { class: 'away' }, 'away') : null,
		// A count only when folded: open, the cards are there to see.
		folded ? h('span', { class: 'trail' }, String(b.cards.length)) : null);
	head.dataset.focusKey = b.key;
	head.addEventListener('click', () => send({ type: 'toggleBox', key: b.key }));
	head.addEventListener('keydown', (e) => {
		if (e.key === 'Enter' || e.key === ' ') {
			e.preventDefault();
			send({ type: 'toggleBox', key: b.key });
		}
	});
	return h('div', { class: `box${folded ? ' folded' : ''}` }, head, folded ? null : h('div', { class: 'box-cards' }, ...cards()));
}

/**
 * A Sandboxes checkout's head row: its label (`name`, else its folder's), New worktree and + on
 * hover, In use (a button to its card) when a card is for it, then its git mark.
 */
function idleHead(machine: string, it: IdleItemView, name = it.name, repo = true): HTMLElement {
	const inUse = it.card ? h('button', { type: 'button', class: 'in-use', title: 'Go to its card' }, 'In use') : null;
	inUse?.addEventListener('click', (e) => {
		e.stopPropagation();
		send({ type: 'openCard', key: it.card! });
	});
	return h('div', { class: 'row card-head idle', title: `${it.folder}${it.card ? '\nIn use' : '\nNo terminals'}` },
		cardLabel(name, it.sub),
		historyButton(machine, it.folder, name),
		repo ? iconButton('worktree', `New worktree of ${name}`, () => send({ type: 'newIdleWorktree', machine, folder: it.folder })) : null,
		iconButton('plus', `New terminal in ${name}`, () => send({ type: 'newIdleTerminal', machine, folder: it.folder })),
		inUse,
		gitMark(it.git, (action) => send({ type: 'idleGit', machine, folder: it.folder, action })));
}

/** A worktree in Sandboxes, as an In use card with no terminals; one in use is dashed and opens its card. */
function idleCard(machine: string, it: IdleItemView): HTMLElement {
	const head = idleHead(machine, it);
	if (it.card) {
		const key = it.card;
		head.addEventListener('click', () => send({ type: 'openCard', key }));
	}
	return h('section', { class: `card empty-card idle-card${it.card ? ' in-use-card' : ''}` }, head, historyDrawer(machine, it.folder));
}

/**
 * A repo in Sandboxes: its main checkout as the head (with a checkout's actions; the repo's name
 * when it was not found), its worktrees under it, folded until opened.
 */
function idleRepo(machine: string, r: IdleRepoView, s: ViewState): HTMLElement {
	const key = idleRepoKey(machine, r.folder);
	const many = r.worktrees.length > 0;
	const open = many && s.idleOpen.includes(key);
	const toggle = () => send({ type: 'toggleIdle', key });
	const head = r.main
		? idleHead(machine, r.main, r.repo, !r.workspaces)
		: h('div', { class: 'row card-head idle', title: `${r.folder}\nNot under /workspaces` }, cardLabel(r.repo, []));
	if (many) {
		const n = r.worktrees.length;
		head.dataset.tip += `\n${n} worktree${n === 1 ? '' : 's'}`;
	}
	head.prepend(many ? icon('chevron', 'icon chevron') : h('span', { class: 'chevron-space' }));
	if (many) {
		head.classList.add('toggles');
		head.setAttribute('role', 'button');
		head.setAttribute('tabindex', '0');
		head.setAttribute('aria-expanded', String(open));
		head.dataset.focusKey = key;
		head.addEventListener('click', toggle);
		head.addEventListener('keydown', (e) => {
			if (e.target === head && (e.key === 'Enter' || e.key === ' ')) {
				e.preventDefault();
				toggle();
			}
		});
	} else if (r.main?.card) {
		const card = r.main.card;
		head.addEventListener('click', () => send({ type: 'openCard', key: card }));
	}
	const main = h('section', { class: `card empty-card idle-card repo-card${r.main?.card ? ' in-use-card' : ''}` }, head,
		r.main ? historyDrawer(machine, r.main.folder) : null);
	return h('div', { class: 'tree' }, main,
		open ? h('div', { class: 'tree-children' }, ...r.worktrees.map((w) => idleCard(machine, w))) : null);
}

/** The keys Sandboxes folds by: the section (open when listed in idleOpen) and a machine's group in it. */
const IDLE_KEY = '*';
const idleGroupKey = (machine: string): string => `idle:${machine}`;

/** An accordion heading as This computer's: chevron, icon, label, count (folded only), then any extra. */
function sectionHead(key: string, open: boolean, iconName: string, label: string, tip: string, count: number, onToggle: () => void, cls = '', extra: Child = null): HTMLElement {
	const head = h('div', { class: `row box-head ${cls}`.trim(), role: 'button', tabindex: '0', 'aria-expanded': String(open), title: tip },
		icon('chevron', 'icon chevron'),
		icon(iconName),
		h('span', { class: 'label' }, label),
		open ? null : h('span', { class: 'trail' }, String(count)),
		extra);
	head.dataset.focusKey = key;
	head.addEventListener('click', onToggle);
	head.addEventListener('keydown', (e) => {
		if (e.target === head && (e.key === 'Enter' || e.key === ' ')) {
			e.preventDefault();
			onToggle();
		}
	});
	return head;
}

/**
 * Sandboxes: devc machines' checkouts under /workspaces, a section of its own above This computer,
 * folded until opened: a tree per repo (see idleRepo), those in use marked. More than one machine:
 * a group per machine, open by default.
 */
function idleSectionEl(s: ViewState): HTMLElement | null {
	const machines = s.idle.filter((v) => v.repos.length);
	if (!machines.length) {
		return null;
	}
	const open = s.idleOpen.includes(IDLE_KEY);
	const countOf = (v: IdleView) => v.repos.length;
	const count = machines.reduce((n, v) => n + countOf(v), 0);
	const one = machines.length === 1 ? machines[0].machine : null;
	const head = sectionHead(`idle:${IDLE_KEY}`, open, 'workspaces', one ? `Sandboxes · ${one}` : 'Sandboxes',
		'Repos and worktrees under /workspaces', count,
		() => send({ type: 'toggleIdle', key: IDLE_KEY }), 'host-head');
	let body: HTMLElement | null = null;
	if (open) {
		const list = (v: IdleView) => h('div', { class: 'box-cards' }, ...v.repos.map((r) => idleRepo(v.machine, r, s)));
		if (one) {
			body = list(machines[0]);
		} else {
			const folds = new Set(s.folded);
			body = h('div', { class: 'box-cards' }, ...machines.map((v) => {
				const key = idleGroupKey(v.machine);
				const folded = folds.has(key);
				const group = sectionHead(key, !folded, 'machine', v.machine, `${v.machine}: repos and worktrees under /workspaces`, countOf(v),
					() => send({ type: 'toggleBox', key }));
				return h('div', { class: `box${folded ? ' folded' : ''}` }, group, folded ? null : list(v));
			}));
		}
	}
	return h('div', { class: `box host${open ? '' : ' folded'}` }, head, body);
}

/** This computer: always its own section, with its own This workspace toggle. */
function hostEl(s: ViewState, folded: boolean): HTMLElement {
	const workspace = s.hostScope === 'workspace';
	const tip = workspace ? "This computer: showing this workspace's repos. Show every repo" : "This computer: show only this workspace's repos";
	const toggle = h('button', { type: 'button', class: 'scope', 'aria-pressed': String(workspace), title: tip, 'aria-label': tip }, icon('folder'));
	toggle.addEventListener('click', (e) => {
		e.stopPropagation();
		send({ type: 'setHostScope', scope: workspace ? 'all' : 'workspace' });
	});
	const count = s.host.reduce((n, b) => n + b.cards.length, 0);
	const head = sectionHead(HOST_KEY, !folded, 'host', workspace ? 'This computer · this workspace' : 'This computer', 'This computer', count,
		() => send({ type: 'toggleBox', key: HOST_KEY }), 'host-head', toggle);
	const folds = new Set(s.folded);
	const boxes = s.host.filter((b) => b.cards.length);
	const body = folded ? null : boxes.length
		? h('div', { class: 'box-cards' }, ...boxes.map((b) => boxEl(b, folds.has(b.key), undefined, s)))
		: h('div', { class: 'empty' }, !workspace ? 'No terminals on this computer.'
			: s.hasWorkspace ? "No repos or terminals in this workspace's folders." : 'No folder open in this window.');
	return h('div', { class: `box host${folded ? ' folded' : ''}` }, head, body);
}

/** The key This computer's section folds by (By machine's box for it used the same). */
const HOST_KEY = 'm:';

function header(group: Grouping, scope: Scope, root: FilesRoot): HTMLElement {
	const workspace = scope === 'workspace';
	const tip = workspace ? "Machines: showing this workspace's repos. Show every repo" : "Machines: show only this workspace's repos";
	const toggle = h('button', { type: 'button', class: 'scope', 'aria-pressed': String(workspace), title: tip, 'aria-label': tip }, icon('folder'));
	toggle.addEventListener('click', () => send({ type: 'setScope', scope: workspace ? 'all' : 'workspace' }));
	const picker = h('div', { class: 'picker', role: 'radiogroup', 'aria-label': 'Group repos' });
	for (const g of GROUPINGS) {
		const b = h('button', { type: 'button', role: 'radio', 'aria-checked': String(g.id === group), title: g.tip, 'aria-label': g.tip }, icon(g.icon));
		b.addEventListener('click', () => send({ type: 'setGroup', group: g.id }));
		picker.append(b);
	}
	// Where the Files view starts: Active (the card's folder), Focused, or Root (its machine's /).
	const files = h('div', { class: 'picker', role: 'radiogroup', 'aria-label': 'Files starts at' });
	for (const r of FILES_ROOTS) {
		const b = h('button', { type: 'button', role: 'radio', 'aria-checked': String(r.id === root), title: r.tip, 'aria-label': r.tip }, icon(r.icon));
		b.addEventListener('click', () => send({ type: 'setFilesRoot', root: r.id }));
		files.append(b);
	}
	return h('header', { class: 'header' }, h('span', { class: 'title' }, workspace ? 'This workspace' : 'In use'), toggle, picker, files);
}

const app = document.getElementById('app')!;
let state: ViewState | null = null;
/** The state last drawn, as JSON. */
let drawn = '';
let error: string | null = null;

function render(): void {
	// Keep keyboard focus on the same row or card across redraws.
	const focused = document.activeElement;
	const focusKey = focused instanceof HTMLElement ? focused.dataset.focusKey : undefined;
	// The panes are rebuilt each time: keep where each was scrolled to.
	const scrolled = [...app.querySelectorAll<HTMLElement>('[data-pane]')].map((el) => [el.dataset.pane, el.scrollTop] as const);
	app.replaceChildren();
	if (error) {
		app.append(h('div', { class: 'error' }, error));
	}
	if (!state) {
		app.append(h('div', { class: 'empty' }, 'Connecting to herdr-core…'));
		return;
	}
	app.append(header(state.group, state.scope, state.filesRoot));
	const s = state;
	const folded = new Set(s.folded);
	// Machines scroll in the main pane; Sandboxes, then This computer, are sections of their own at
	// the bottom, each as tall as it needs (at most part of the view), so host and sandbox cards never mix.
	const main = h('div', { class: 'pane main', 'data-pane': 'main' });
	const bottom = h('div', { class: 'pane bottom', 'data-pane': 'bottom' });
	for (const b of s.boxes.filter((x) => x.cards.length)) {
		main.append(boxEl(b, folded.has(b.key), s.group === 'machine' ? s.away[b.name ?? ''] : undefined, s));
	}
	if (!main.childElementCount) {
		main.append(h('div', { class: 'empty' }, s.scope === 'all'
			? 'No terminals on other machines. Start one with hc, or from the Herdr app.'
			: "No repos on other machines related to this workspace."));
	}
	bottom.append(hostEl(s, folded.has(HOST_KEY)));
	const idle = idleSectionEl(s);
	app.append(main, ...(idle ? [h('div', { class: 'pane bottom idle-pane', 'data-pane': 'idle' }, idle)] : []), bottom);
	for (const [pane, top] of scrolled) {
		const el = app.querySelector<HTMLElement>(`[data-pane="${pane}"]`);
		if (el) {
			el.scrollTop = top;
		}
	}
	if (focusKey) {
		[...app.querySelectorAll<HTMLElement>('[data-focus-key]')].find((el) => el.dataset.focusKey === focusKey)?.focus();
	}
}

window.addEventListener('message', (e: MessageEvent<ToView>) => {
	const msg = e.data;
	if (msg.type === 'state') {
		// Most pushes change nothing drawn; a redraw would only reset hover and focus.
		const text = JSON.stringify(msg.state);
		if (text === drawn) {
			return;
		}
		drawn = text;
		state = msg.state;
	} else if (msg.type === 'sessions') {
		sessionLists.set(historyKey(msg.machine, msg.folder), { loading: false, sessions: msg.sessions, error: msg.error });
	} else if (msg.type === 'error') {
		if (msg.message === error) {
			return;
		}
		error = msg.message;
	}
	render();
	showTip();
});

// The tooltip: the hovered element's data-tip, after a pause, in the hover widget's colors. It
// lives outside #app and finds its element again by the pointer after a redraw.
const tip = h('div', { class: 'tooltip', role: 'tooltip' });
tip.hidden = true;
document.body.append(tip);
let pointer: { x: number; y: number } | null = null;
let tipText: string | null = null;
let tipTimer: ReturnType<typeof setTimeout> | undefined;

function tipTarget(): HTMLElement | null {
	const el = pointer ? document.elementFromPoint(pointer.x, pointer.y) : null;
	return el instanceof Element ? el.closest<HTMLElement>('[data-tip]') : null;
}

function placeTip(target: HTMLElement): void {
	const r = target.getBoundingClientRect();
	tip.hidden = false;
	const w = tip.offsetWidth;
	const hgt = tip.offsetHeight;
	const below = r.bottom + 4 + hgt <= window.innerHeight;
	tip.style.top = `${below ? r.bottom + 4 : Math.max(0, r.top - 4 - hgt)}px`;
	tip.style.left = `${Math.max(4, Math.min(r.left, window.innerWidth - w - 4))}px`;
}

function hideTip(): void {
	clearTimeout(tipTimer);
	tipText = null;
	tip.hidden = true;
}

/** Shows, moves or hides the tooltip for what is under the pointer now. */
function showTip(): void {
	const target = tipTarget();
	const text = target?.dataset.tip ?? null;
	if (text === tipText) {
		if (target && !tip.hidden) {
			placeTip(target);
		}
		return;
	}
	hideTip();
	if (text) {
		tipText = text;
		tipTimer = setTimeout(() => {
			const now = tipTarget();
			if (now && now.dataset.tip === tipText) {
				tip.textContent = tipText;
				placeTip(now);
			}
		}, 500);
	}
}

document.addEventListener('mousemove', (e) => {
	pointer = { x: e.clientX, y: e.clientY };
	showTip();
});
document.addEventListener('mouseleave', () => {
	pointer = null;
	hideTip();
});
document.addEventListener('mousedown', hideTip);
document.addEventListener('scroll', hideTip, true);

// Ages tick over.
setInterval(() => {
	render();
	showTip();
}, 60000);
render();
send({ type: 'ready' });
