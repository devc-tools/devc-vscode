// The window title names the card in front: the one whose terminal is focused (an editor tab, or
// the panel's), or the one holding the active tab's file. VS Code has no API for the title, only
// the `window.title` setting, and only its workspace value is this window's alone: so this runs
// only while `devcSidebar.windowTitle` is set, in a `.code-workspace` (saved or untitled), or in a
// folder window whose own `.vscode/settings.json` sets it (where its `window.title` lives too).

import * as vscode from 'vscode';
import type { FrontCard } from './front';
import type { Store } from './store';
import { applyTitle, expandTitle, rowTitle, TITLE_WRITTEN_KEY, type TitleStore } from './title';

const SETTING = 'windowTitle';
const DEBOUNCE_MS = 300;

export class WindowTitle implements vscode.Disposable {
	private readonly subs: vscode.Disposable[];
	private timer: ReturnType<typeof setTimeout> | undefined;
	private runs = 0;
	private readonly io: TitleStore;

	constructor(private readonly store: Store, private readonly front: FrontCard, state: vscode.Memento) {
		const config = () => vscode.workspace.getConfiguration('window');
		this.io = {
			current: () => config().inspect<string>('title')?.workspaceValue,
			write: (value) => config().update('title', value, vscode.ConfigurationTarget.Workspace),
			state,
		};
		this.subs = [
			front.onDidChange(() => this.schedule()),
			vscode.workspace.onDidChangeConfiguration((e) => {
				if (e.affectsConfiguration(`devcSidebar.${SETTING}`) || e.affectsConfiguration('window.title')) {
					this.schedule();
				}
			}),
		];
		this.schedule();
	}

	/** Cards changed (a branch, a terminal's title): the title may say something else now. */
	changed(): void {
		this.schedule();
	}

	private schedule(): void {
		clearTimeout(this.timer);
		this.timer = setTimeout(() => {
			this.update().catch((err) => console.error(`devc Sidebar: window title: ${err instanceof Error ? err.message : String(err)}`));
		}, DEBOUNCE_MS);
	}

	/**
	 * Whether this window has a `window.title` of its own to write: a `.code-workspace`'s (saved, or
	 * untitled in VS Code's storage), or a folder window's `.vscode/settings.json` when that file
	 * sets `devcSidebar.windowTitle` (a user-level one alone doesn't write into folders).
	 */
	private writable(): boolean {
		const file = vscode.workspace.workspaceFile;
		if (file) {
			return file.scheme === 'file' || file.scheme === 'untitled';
		}
		const own = vscode.workspace.getConfiguration('devcSidebar').inspect<string | null>(SETTING)?.workspaceValue;
		return (vscode.workspace.workspaceFolders?.length ?? 0) === 1 && typeof own === 'string' && own.trim() !== '';
	}

	private async update(): Promise<void> {
		const run = ++this.runs;
		const writable = this.writable();
		if (!writable && this.io.state.get<string>(TITLE_WRITTEN_KEY) === undefined) {
			return;
		}
		// Not writable any more (the folder's setting removed) with a title written: the original comes back.
		const template = writable ? vscode.workspace.getConfiguration('devcSidebar').get<string | null>(SETTING)?.trim() ?? '' : '';
		let title = '';
		if (template) {
			const source = this.front.source();
			if (source.kind === 'keep') {
				return;
			}
			// A folder card names its folder; terminals with no folder, like a file no card holds, restore.
			if (source.kind === 'card' && source.card.folder) {
				title = expandTitle(template, source.card, source.row ? rowTitle(source.row, source.card) : '');
			}
		}
		if (run === this.runs) {
			await applyTitle(title, this.io);
		}
	}

	dispose(): void {
		clearTimeout(this.timer);
		for (const s of this.subs) {
			s.dispose();
		}
	}
}
