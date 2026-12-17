// The window title names the card in front: the one whose terminal is focused (an editor tab, or
// the panel's), or the one holding the active tab's file. VS Code has no API for the title, only
// the `window.title` setting, and only its workspace value is this window's alone: so this runs
// only while `devcSidebar.windowTitle` is set, in a `.code-workspace` (saved or untitled), or in a
// folder window whose own `.vscode/settings.json` sets it (where its `window.title` lives too).

import * as vscode from 'vscode';
import { FILES_SCHEME } from './filesProvider';
import type { Card, Row } from './model';
import type { Store } from './store';
import type { AttachTerminals } from './terminals';
import { applyTitle, cardAt, expandTitle, rowTitle, TITLE_WRITTEN_KEY, type TitleStore } from './title';

const SETTING = 'windowTitle';
const DEBOUNCE_MS = 300;

/** The file a tab shows: a text editor's, a diff's modified side, a custom editor's or a notebook's. */
function tabUri(input: unknown): vscode.Uri | undefined {
	if (input instanceof vscode.TabInputText || input instanceof vscode.TabInputCustom || input instanceof vscode.TabInputNotebook) {
		return input.uri;
	}
	if (input instanceof vscode.TabInputTextDiff || input instanceof vscode.TabInputNotebookDiff) {
		return input.modified;
	}
	return undefined;
}

type Source =
	/** Leave the title as it is (a tab that is no card's, such as a settings page). */
	| { kind: 'keep' }
	/** No card: back to the workspace's own title. */
	| { kind: 'restore' }
	| { kind: 'card'; card: Card; row?: Row };

export class WindowTitle implements vscode.Disposable {
	private readonly subs: vscode.Disposable[];
	private timer: ReturnType<typeof setTimeout> | undefined;
	private runs = 0;
	/** The panel's terminal was focused after the last editor tab was. */
	private panelFocused = false;
	private readonly io: TitleStore;

	constructor(private readonly store: Store, private readonly terminals: AttachTerminals, state: vscode.Memento) {
		const config = () => vscode.workspace.getConfiguration('window');
		this.io = {
			current: () => config().inspect<string>('title')?.workspaceValue,
			write: (value) => config().update('title', value, vscode.ConfigurationTarget.Workspace),
			state,
		};
		this.subs = [
			vscode.window.onDidChangeActiveTerminal(() => {
				// An editor tab's terminal is the active tab too; only the panel's needs remembering.
				this.panelFocused = !(vscode.window.tabGroups.activeTabGroup.activeTab?.input instanceof vscode.TabInputTerminal);
				this.schedule();
			}),
			vscode.window.tabGroups.onDidChangeTabGroups(() => this.editorFocused()),
			vscode.window.tabGroups.onDidChangeTabs((e) => {
				if (e.changed.some((t) => t.isActive) || e.opened.length || e.closed.length) {
					this.editorFocused();
				}
			}),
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

	private editorFocused(): void {
		this.panelFocused = false;
		this.schedule();
	}

	private schedule(): void {
		clearTimeout(this.timer);
		this.timer = setTimeout(() => {
			this.update().catch((err) => console.error(`devc Sidebar: window title: ${err instanceof Error ? err.message : String(err)}`));
		}, DEBOUNCE_MS);
	}

	private source(): Source {
		const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
		const terminal = input instanceof vscode.TabInputTerminal || this.panelFocused ? vscode.window.activeTerminal : undefined;
		if (terminal) {
			const address = this.terminals.addressOf(terminal);
			if (!address) {
				return { kind: 'keep' };
			}
			for (const card of this.store.cards()) {
				const row = card.rows.find((r) => r.address === address);
				if (row) {
					return card.folder ? { kind: 'card', card, row } : { kind: 'restore' };
				}
			}
			// Attached, but herdr-core hasn't reported it yet.
			return { kind: 'keep' };
		}
		const uri = tabUri(input);
		if (!uri || (uri.scheme !== 'file' && uri.scheme !== FILES_SCHEME)) {
			return { kind: 'keep' };
		}
		const card = uri.scheme === 'file'
			? cardAt(this.store.cards(), null, uri.fsPath, this.store.sandboxList)
			: cardAt(this.store.cards(), uri.authority, uri.path);
		return card ? { kind: 'card', card } : { kind: 'restore' };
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
			const source = this.source();
			if (source.kind === 'keep') {
				return;
			}
			if (source.kind === 'card') {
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
