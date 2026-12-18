// A card's git mark as actions: ↑ pushes, ↓ pulls (fast-forward only), ● shows the uncommitted
// changes in a multi-file diff. git runs on the card's machine (in a sandbox, in the sandbox), as
// the mark's own git does. A diff's left side is HEAD's copy, read with `git show` there
// (`hc-git:`); its right side is the file as the Files view opens it: this computer's (or a
// sandbox folder mounted from here) as `file:`, so it can be edited, else `hc-files:`.

import * as vscode from 'vscode';
import { fileUri } from './filesView';
import { parseChanged } from './git';
import type { Card } from './model';
import type { Store } from './store';

export const GIT_SCHEME = 'hc-git';

/** `hc-git:<path>?<query>`: a file's content at a commit, read on its machine. */
interface GitRef {
	machine: string | null;
	top: string;
	/** A commit id, so a document cached by VS Code is never a stale HEAD's; '' for no content. */
	commit: string;
	/** Relative to `top`. */
	path: string;
}

function gitUri(ref: GitRef): vscode.Uri {
	// The path's own, for the tab's name and language.
	return vscode.Uri.from({ scheme: GIT_SCHEME, path: `${ref.top}/${ref.path}`, query: JSON.stringify(ref) });
}

export class GitContent implements vscode.TextDocumentContentProvider {
	constructor(private readonly store: Store) {}

	async provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
		const ref = JSON.parse(uri.query) as GitRef;
		if (!ref.commit) {
			return '';
		}
		const r = await this.store.exec(['git', 'show', `${ref.commit}:${ref.path}`], ref.top, ref.machine, 30);
		return r.code === 0 ? r.stdout : '';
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

/** ●: every uncommitted change against HEAD, untracked files included, in one multi-file diff. */
export async function gitChanges(store: Store, c: GitTarget): Promise<void> {
	const top = c.top;
	const [head, status] = await Promise.all([
		store.exec(['git', 'rev-parse', '--verify', '-q', 'HEAD'], top, c.machine, 15),
		store.exec(['git', 'status', '--porcelain=v1', '-z', '--untracked-files=all'], top, c.machine, 30),
	]);
	if (status.code !== 0) {
		failed('git status', c, status.stderr);
		return;
	}
	// No commits yet: everything is new.
	const commit = head.code === 0 ? head.stdout.trim() : '';
	const changed = parseChanged(status.stdout);
	if (!changed.length) {
		void vscode.window.showInformationMessage(`No uncommitted changes in ${where(c)}.`);
		c.recheck();
		return;
	}
	const empty = (path: string) => gitUri({ machine: c.machine, top, commit: '', path });
	const resources = changed.map((f) => {
		const file = fileUri(c.machine, `${top}/${f.path}`, store.sandboxList);
		const left = f.added ? empty(f.path) : gitUri({ machine: c.machine, top, commit, path: f.from ?? f.path });
		const right = f.deleted ? empty(f.path) : file;
		return [file, left, right];
	});
	await vscode.commands.executeCommand('vscode.changes', `Changes · ${where(c)}${c.branch ? ` (${c.branch})` : ''}`, resources);
}
