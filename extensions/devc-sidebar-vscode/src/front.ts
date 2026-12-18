// The card in front: the one whose terminal is focused (an editor tab, or the panel's), or the one
// holding the active tab's file. The window title names it and the Repos view outlines it.

import * as vscode from 'vscode';
import { FILES_SCHEME } from './filesProvider';
import type { Card, Row } from './model';
import type { Store } from './store';
import type { AttachTerminals } from './terminals';
import { cardAt } from './title';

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

export type Source =
	/** Leave things as they are (a tab that is no card's, such as a settings page). */
	| { kind: 'keep' }
	/** A file no card holds. */
	| { kind: 'none' }
	| { kind: 'card'; card: Card; row?: Row };

export class FrontCard implements vscode.Disposable {
	private readonly emitter = new vscode.EventEmitter<void>();
	/** Fires when what's in front may have changed: a terminal or tab focused, a tab opened or closed. */
	readonly onDidChange = this.emitter.event;
	private readonly subs: vscode.Disposable[];
	/** The panel's terminal was focused after the last editor tab was. */
	private panelFocused = false;

	constructor(private readonly store: Store, private readonly terminals: AttachTerminals) {
		this.subs = [
			vscode.window.onDidChangeActiveTerminal(() => {
				// An editor tab's terminal is the active tab too; only the panel's needs remembering.
				this.panelFocused = !(vscode.window.tabGroups.activeTabGroup.activeTab?.input instanceof vscode.TabInputTerminal);
				this.emitter.fire();
			}),
			// A restored terminal known to be ours only now: it may be the one in front.
			terminals.onDidResolve(() => this.emitter.fire()),
			vscode.window.tabGroups.onDidChangeTabGroups(() => this.editorFocused()),
			vscode.window.tabGroups.onDidChangeTabs((e) => {
				if (e.changed.some((t) => t.isActive) || e.opened.length || e.closed.length) {
					this.editorFocused();
				}
			}),
		];
	}

	private editorFocused(): void {
		this.panelFocused = false;
		this.emitter.fire();
	}

	source(): Source {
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
					return { kind: 'card', card, row };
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
		return card ? { kind: 'card', card } : { kind: 'none' };
	}

	dispose(): void {
		for (const s of this.subs) {
			s.dispose();
		}
		this.emitter.dispose();
	}
}
