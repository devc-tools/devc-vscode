// The Repos page: devc web's In use cards, drawn from the ViewState the extension sends. A header
// with the grouping toggle (List / By machine / By repo), then boxes of repo cards. A card's head
// (name, worktree's repo · branch · machine, git mark, agent summary) opens its most urgent row;
// a row opens its terminal. Hovered, a card offers + (new terminal there), a row × (end it).

import { agentMarkPaths, markForApp } from '../agentMarks';
import type { BoxView, CardView, FromView, Grouping, RowView, Scope, ToView, ViewState } from '../protocol';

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
	close: ['M4.5 4.5l7 7M11.5 4.5l-7 7'],
	chevron: ['M6 4l4 4-4 4'],
	folder: ['M2.5 4.5a1 1 0 0 1 1-1h3l1.5 1.5h4.5a1 1 0 0 1 1 1v5.5a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1z'],
};

const GROUPINGS: { id: Grouping; icon: string; tip: string }[] = [
	{ id: 'none', icon: 'list', tip: 'List every repo together' },
	{ id: 'machine', icon: 'machine', tip: 'Group repos by machine' },
	{ id: 'repo', icon: 'repo', tip: 'Group each repo with its worktrees' },
];

type Child = Node | string | null | undefined | false;

function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
	const el = document.createElement(tag);
	for (const [k, v] of Object.entries(attrs)) {
		el.setAttribute(k, v);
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

/** devc web's git mark: ● N to commit, ↑N to push, ↓N to pull; nothing when clean. */
function gitMark(git: CardView['git']): Element | null {
	if (!git || (git.changes === 0 && git.ahead === 0 && git.behind === 0)) {
		return null;
	}
	const tip = [
		git.changes ? `${git.changes} change${git.changes === 1 ? '' : 's'} to commit` : '',
		git.ahead ? `${git.ahead} commit${git.ahead === 1 ? '' : 's'} to push` : '',
		git.behind ? `${git.behind} commit${git.behind === 1 ? '' : 's'} to pull` : '',
	].filter(Boolean).join(', ');
	return h('span', { class: 'git-mark', title: tip },
		git.changes ? h('span', { class: 'changes' }, `● ${git.changes}`) : null,
		git.ahead ? h('span', { class: 'ahead' }, `↑${git.ahead}`) : null,
		git.behind ? h('span', { class: 'behind' }, `↓${git.behind}`) : null);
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
		r.agent && r.agent.state !== 'idle' ? h('span', { class: `state ${r.agent.state}` }, STATUS_LABEL[r.agent.state]) : null,
		h('span', { class: 'trail' }, r.agent ? age(r.agent.since) : ''),
		iconButton('close', `End ${r.label}`, () => send({ type: 'endRow', address: r.address })));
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

function cardEl(c: CardView): HTMLElement {
	const idle = !c.top || c.top.status === 'idle';
	const empty = c.rows.length === 0;
	const tip = empty ? `${c.folder}\nNo terminals: click for a new one` : c.folder ?? 'Terminals outside any repo';
	const head = h('div', { class: `row card-head${idle ? ' idle' : ''}`, role: 'button', tabindex: '0', title: tip },
		h('span', { class: 'label' },
			h('span', { class: 'name' }, c.name),
			c.sub ? h('span', { class: 'sub' }, c.sub) : null),
		c.top && c.top.status !== 'idle' ? h('span', { class: `badge ${c.top.status}`, title: `${c.top.count} ${STATUS_LABEL[c.top.status]}` }, String(c.top.count)) : null,
		gitMark(c.git),
		iconButton('plus', c.folder ? `New terminal in ${c.name}` : 'New terminal', () => send({ type: 'newTerminal', key: c.key })));
	head.dataset.focusKey = c.key;
	const open = () => send({ type: 'openCard', key: c.key });
	head.addEventListener('click', open);
	head.addEventListener('keydown', (e) => {
		if (e.key === 'Enter') {
			open();
		}
	});
	const card = h('section', { class: `card${c.folder ? '' : ' other'}${empty ? ' empty-card' : ''}` }, head);
	for (const r of c.rows) {
		card.append(rowEl(r));
	}
	return card;
}

function boxEl(b: BoxView, folded: boolean, away: string | undefined): HTMLElement {
	if (b.name === null) {
		return h('div', { class: 'box plain' }, ...b.cards.map(cardEl));
	}
	const kindIcon = b.kind === 'host' ? 'host' : b.kind === 'repo' ? 'repo' : b.kind === 'other' ? 'terminal' : 'machine';
	const head = h('div', { class: 'row box-head', role: 'button', tabindex: '0', 'aria-expanded': String(!folded), title: away ? `${b.name}: ${away}` : b.name },
		icon('chevron', 'icon chevron'),
		icon(kindIcon),
		h('span', { class: 'label' }, b.name),
		away ? h('span', { class: 'away' }, 'away') : null,
		h('span', { class: 'trail' }, String(b.cards.length)));
	head.dataset.focusKey = b.key;
	head.addEventListener('click', () => send({ type: 'toggleBox', key: b.key }));
	head.addEventListener('keydown', (e) => {
		if (e.key === 'Enter' || e.key === ' ') {
			e.preventDefault();
			send({ type: 'toggleBox', key: b.key });
		}
	});
	return h('div', { class: `box${folded ? ' folded' : ''}` }, head, folded ? null : h('div', { class: 'box-cards' }, ...b.cards.map(cardEl)));
}

function header(group: Grouping, scope: Scope): HTMLElement {
	const workspace = scope === 'workspace';
	const tip = workspace ? "Showing this workspace's repos: show every repo" : "Show only this workspace's repos";
	const toggle = h('button', { type: 'button', class: 'scope', 'aria-pressed': String(workspace), title: tip, 'aria-label': tip }, icon('folder'));
	toggle.addEventListener('click', () => send({ type: 'setScope', scope: workspace ? 'all' : 'workspace' }));
	const picker = h('div', { class: 'picker', role: 'radiogroup', 'aria-label': 'Group repos' });
	for (const g of GROUPINGS) {
		const b = h('button', { type: 'button', role: 'radio', 'aria-checked': String(g.id === group), title: g.tip, 'aria-label': g.tip }, icon(g.icon));
		b.addEventListener('click', () => send({ type: 'setGroup', group: g.id }));
		picker.append(b);
	}
	return h('header', { class: 'header' }, h('span', { class: 'title' }, workspace ? 'This workspace' : 'In use'), toggle, picker);
}

const app = document.getElementById('app')!;
let state: ViewState | null = null;
let error: string | null = null;

function render(): void {
	// Keep keyboard focus on the same row or card across redraws.
	const focused = document.activeElement;
	const focusKey = focused instanceof HTMLElement ? focused.dataset.focusKey : undefined;
	app.replaceChildren();
	if (error) {
		app.append(h('div', { class: 'error' }, error));
	}
	if (!state) {
		app.append(h('div', { class: 'empty' }, 'Connecting to herdr-core…'));
		return;
	}
	app.append(header(state.group, state.scope));
	const boxes = state.boxes.filter((b) => b.cards.length);
	if (boxes.length === 0) {
		const text = state.scope === 'all'
			? 'No terminals. Start one with hc, or from the Herdr app.'
			: state.hasWorkspace ? "No repos or terminals in this workspace's folders." : 'No folder open in this window.';
		app.append(h('div', { class: 'empty' }, text));
	}
	const folded = new Set(state.folded);
	for (const b of boxes) {
		const machine = b.kind === 'machine' ? b.name ?? '' : '';
		app.append(boxEl(b, folded.has(b.key), state.away[machine]));
	}
	if (focusKey) {
		[...app.querySelectorAll<HTMLElement>('[data-focus-key]')].find((el) => el.dataset.focusKey === focusKey)?.focus();
	}
}

window.addEventListener('message', (e: MessageEvent<ToView>) => {
	const msg = e.data;
	if (msg.type === 'state') {
		state = msg.state;
	} else if (msg.type === 'error') {
		error = msg.message;
	}
	render();
});

// Ages tick over.
setInterval(render, 60000);
render();
send({ type: 'ready' });
