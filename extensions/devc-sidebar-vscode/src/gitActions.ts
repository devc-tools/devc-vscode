// A card's git mark as actions: ↑ pushes, ↓ pulls (fast-forward only); ● opens the checkout in
// Source Control (scm.ts). git runs on the card's machine (in a sandbox, in the sandbox), as the
// mark's own git does. A file's committed or staged copy is read with `git show` there (`hc-git:`).

import * as vscode from 'vscode';
import type { Card } from './model';
import type { Store } from './store';

export const GIT_SCHEME = 'hc-git';

/** `hc-git:<path>?<query>`: a file's content at a commit, read on its machine. */
export interface GitRef {
	machine: string | null;
	top: string;
	/**
	 * A commit id, so a document cached by VS Code is never a stale HEAD's; ':' for the index
	 * (GitContent.changed tells open ones to read again); '' for no content.
	 */
	commit: string;
	/** Relative to `top`. */
	path: string;
}

export function gitUri(ref: GitRef): vscode.Uri {
	// The path's own, for the tab's name and language.
	return vscode.Uri.from({ scheme: GIT_SCHEME, path: `${ref.top}/${ref.path}`, query: JSON.stringify(ref) });
}

export class GitContent implements vscode.TextDocumentContentProvider, vscode.Disposable {
	private readonly emitter = new vscode.EventEmitter<vscode.Uri>();
	readonly onDidChange = this.emitter.event;

	constructor(private readonly store: Store) {}

	async provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
		const ref = JSON.parse(uri.query) as GitRef;
		if (!ref.commit) {
			return '';
		}
		const spec = ref.commit === ':' ? `:${ref.path}` : `${ref.commit}:${ref.path}`;
		const r = await this.store.exec(['git', 'show', spec], ref.top, ref.machine, 30);
		return r.code === 0 ? r.stdout : '';
	}

	/** A checkout's index may have changed: its open index copies read again. */
	changed(machine: string | null, top: string): void {
		for (const doc of vscode.workspace.textDocuments) {
			if (doc.uri.scheme === GIT_SCHEME) {
				const ref = JSON.parse(doc.uri.query) as GitRef;
				if (ref.commit === ':' && ref.machine === machine && ref.top === top) {
					this.emitter.fire(doc.uri);
				}
			}
		}
	}

	dispose(): void {
		this.emitter.dispose();
	}
}

/** What git actions act on: an In use card's checkout or a Not in use one. */
export interface GitTarget {
	name: string;
	machine: string | null;
	/** The checkout's top: git runs here. */
	top: string;
	branch: string | null;
	ahead: number;
	behind: number;
	changes: number;
	/** Reads its counts again, after acting. */
	recheck(): void;
}

/** An In use card's checkout, if it is one. */
export function cardTarget(c: Card, store: Store): GitTarget | undefined {
	const g = c.git;
	const folder = c.folder;
	if (!g || !folder) {
		return undefined;
	}
	return { name: c.name, machine: c.machine, top: g.top, branch: g.branch, ahead: g.ahead, behind: g.behind, changes: g.changes, recheck: () => store.recheckGit(c.machine, folder) };
}

const where = (c: GitTarget): string => `${c.name}${c.machine ? ` on ${c.machine}` : ''}`;

function failed(what: string, c: GitTarget, stderr: string): void {
	const last = stderr.trim().split('\n').slice(-3).join(' ');
	void vscode.window.showErrorMessage(`${what} failed in ${where(c)}${last ? `: ${last}` : ''}`);
}

async function run(store: Store, c: GitTarget, argv: string[], what: string): Promise<void> {
	const top = c.top;
	const r = await vscode.window.withProgress(
		{ location: vscode.ProgressLocation.Notification, title: `${what} ${where(c)}…` },
		() => store.exec(argv, top, c.machine, 180));
	c.recheck();
	if (r.code !== 0) {
		failed(what, c, r.stderr || r.stdout);
	}
}

/** ↑: `git push`, after asking (it goes to the remote). */
export async function gitPush(store: Store, c: GitTarget): Promise<void> {
	if (!c.ahead) {
		return;
	}
	const n = `${c.ahead} commit${c.ahead === 1 ? '' : 's'}`;
	const ok = await vscode.window.showInformationMessage(`Push ${n} on ${c.branch ?? 'this branch'} from ${where(c)}?`, { modal: true }, 'Push');
	if (ok === 'Push') {
		await run(store, c, ['git', 'push'], 'Pushing');
	}
}

/** ↓: `git pull --ff-only`: never a merge commit; a diverged branch says so instead. */
export async function gitPull(store: Store, c: GitTarget): Promise<void> {
	if (!c.behind) {
		return;
	}
	await run(store, c, ['git', 'pull', '--ff-only'], 'Pulling');
}

/**
 * Opens an editor in the active tab group even when it holds terminals: VS Code locks a group
 * made for a terminal editor (`workbench.editor.autoLockGroups`, on for terminals by default),
 * and opens anything else in a new group beside it. The lock can't be read, so a group with a
 * terminal is taken to be locked: unlocked for the open, locked again after.
 */
export async function inActiveGroup(open: () => Thenable<unknown>): Promise<void> {
	const locks = vscode.workspace.getConfiguration('workbench.editor').get<Record<string, boolean>>('autoLockGroups') ?? {};
	const group = vscode.window.tabGroups.activeTabGroup;
	const locked = locks.terminalEditor !== false && vscode.window.tabGroups.all.length > 1
		&& group.tabs.some((t) => t.input instanceof vscode.TabInputTerminal);
	if (!locked) {
		await open();
		return;
	}
	await vscode.commands.executeCommand('workbench.action.unlockEditorGroup');
	try {
		await open();
	} finally {
		await vscode.commands.executeCommand('workbench.action.lockEditorGroup');
	}
}
