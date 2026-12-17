// The window title's text: `devcSidebar.windowTitle` filled in for a card, and writing it into the
// workspace's `window.title` without losing the one set by hand. No vscode import: unit-tested.

import { type Card, type Row, type Sandbox, SANDBOX_MOUNT, sandboxMachine } from './model';

/** What this extension last wrote to `window.title`, to tell it from yours. */
export const TITLE_WRITTEN_KEY = 'devcSidebar.windowTitle.written';
/** The workspace's own `window.title` (`{}` when unset), restored on clear. */
export const TITLE_ORIGINAL_KEY = 'devcSidebar.windowTitle.original';

const within = (path: string, dir: string): boolean => {
	const d = dir.replace(/\/+$/, '');
	return path === d || path.startsWith(`${d}/`) || (d === '' && path.startsWith('/'));
};

/**
 * The terminal's own title, as a card's row shows it: empty when it only repeats the card's
 * folder name or the program's name (what a shell's prompt usually sets).
 */
export function rowTitle(row: Pick<Row, 'label' | 'program' | 'address'>, card: Pick<Card, 'name'>): string {
	const label = row.label.trim();
	return !label || label === card.name || label === row.program || label === row.address ? '' : label;
}

/**
 * `template` with `${branch}`, `${project}`, `${folder}`, `${machine}` and `${title}` filled in for
 * a card; anything else in it (VS Code's own `${rootNameShort}`, `${separator}`, …) is left as
 * written. `branch` is the folder's name off a branch or outside git; `project` the repo's name
 * (the folder's outside git); `machine` empty on This computer. A `$` in a value becomes `＄`:
 * VS Code reads any `$` in `window.title` as a variable's start and drops the rest. Trimmed.
 */
export function expandTitle(template: string, card: Pick<Card, 'name' | 'machine' | 'git'>, title = ''): string {
	const branch = card.git?.branch;
	const values: Record<string, string> = {
		branch: branch && branch !== 'detached' ? branch : card.name,
		project: card.git?.name ?? card.name,
		folder: card.name,
		machine: card.machine ?? '',
		title,
	};
	return template
		.replace(/\$\{(\w+)\}/g, (match, name: string) => (Object.hasOwn(values, name) ? values[name].replace(/\$/g, '＄') : match))
		.trim();
}

/**
 * The card a file belongs to: the one on its machine whose folder holds it, the deepest. A file on
 * this computer with none there, under a sandbox's folder mounted from here, is looked for at its
 * path in that sandbox.
 */
export function cardAt(cards: readonly Card[], machine: string | null, path: string, sandboxes: readonly Sandbox[] = []): Card | undefined {
	const find = (m: string | null, p: string) => cards
		.filter((c) => c.machine === m && c.folder && within(p, c.folder))
		.sort((a, b) => b.folder!.length - a.folder!.length)[0];
	const card = find(machine, path);
	if (card || machine !== null) {
		return card;
	}
	for (const s of sandboxes) {
		const local = s.folder.replace(/\/+$/, '');
		if (s.mode && local && within(path, local)) {
			const found = find(sandboxMachine(s.name), SANDBOX_MOUNT[s.mode] + path.slice(local.length));
			if (found) {
				return found;
			}
		}
	}
	return undefined;
}

/** Reads and writes the workspace's `window.title` and what this extension remembers of it. */
export interface TitleStore {
	/** `window.title`'s workspace value. */
	current(): string | undefined;
	/** Sets (or, `undefined`, removes) `window.title`'s workspace value. */
	write(value: string | undefined): PromiseLike<void>;
	state: { get<T>(key: string): T | undefined; update(key: string, value: unknown): PromiseLike<void> };
}

/**
 * Puts `title` in `window.title`, or with `''` restores the workspace's own title, but only while
 * what is there is still what this extension wrote: one set by hand since becomes the one restored.
 */
export async function applyTitle(title: string, store: TitleStore): Promise<void> {
	const current = store.current();
	const written = store.state.get<string>(TITLE_WRITTEN_KEY);
	let original = store.state.get<{ value?: string }>(TITLE_ORIGINAL_KEY)?.value;
	if (current !== written) {
		original = current;
		await store.state.update(TITLE_ORIGINAL_KEY, { value: current });
	}
	if (!title) {
		if (written !== undefined) {
			if (current === written) {
				await store.write(original);
			}
			await store.state.update(TITLE_WRITTEN_KEY, undefined);
		}
		return;
	}
	if (title !== written) {
		await store.state.update(TITLE_WRITTEN_KEY, title);
	}
	if (title !== current) {
		await store.write(title);
	}
}
