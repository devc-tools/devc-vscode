// Split a devc Sidebar terminal: a new herdr-core shell in the same working folder, on the same
// machine. In an editor, Split Right / Split Down open it in a new editor group beside or below;
// in the panel, VS Code splits side by side only (Split). `devcSidebar.hcTerminal` says whether
// the active terminal is one of ours, for the terminal context menu.
//
// VS Code's own editor split (Split Right / Down / Up / Left, the title bar's split) copies a
// terminal editor's launch config: for ours, a second `hc attach` on the same agent. That copy is
// swapped for a new shell in the same folder, in the copy's group.

import * as vscode from 'vscode';
import { machineOf } from './model';
import type { Store } from './store';
import type { AttachTerminals } from './terminals';

type How = 'right' | 'down' | 'panel';

const isTerminal = (x: unknown): x is vscode.Terminal =>
	typeof x === 'object' && x !== null && 'creationOptions' in x && 'sendText' in x;

export function registerSplitCommands(terminals: AttachTerminals, store: Store): vscode.Disposable[] {
	const mark = (t: vscode.Terminal | undefined) =>
		void vscode.commands.executeCommand('setContext', 'devcSidebar.hcTerminal', terminals.addressOf(t) !== undefined);
	mark(vscode.window.activeTerminal);

	/**
	 * `clicked`: the terminal right-clicked (the context menu passes it); `activeTerminal` can still
	 * name the last terminal used before it, so it is only for the Command Palette.
	 */
	const split = async (how: How, clicked?: unknown) => {
		const t = isTerminal(clicked) ? clicked : vscode.window.activeTerminal;
		const address = terminals.addressOf(t);
		if (!t || !address) {
			throw new Error('Split works on terminals opened from devc Sidebar');
		}
		const machine = machineOf(address);
		// The folder its program is in now; unknown (not seen yet) starts in the machine's home.
		const cwd = store.rows().find((r) => r.address === address)?.folder;
		// Started before the group is made, so a failure leaves no empty group.
		const shell = await terminals.startShell(cwd, machine);
		if (how === 'panel') {
			terminals.show(shell, 'shell', machine, { parentTerminal: t });
			return;
		}
		await vscode.commands.executeCommand(how === 'right' ? 'workbench.action.newGroupRight' : 'workbench.action.newGroupBelow');
		terminals.show(shell, 'shell', machine, { viewColumn: vscode.ViewColumn.Active });
	};

	const run = (id: string, how: How) => vscode.commands.registerCommand(id, async (clicked?: unknown) => {
		try {
			await split(how, clicked);
		} catch (err) {
			void vscode.window.showErrorMessage(`devc Sidebar: ${err instanceof Error ? err.message : String(err)}`);
		}
	});

	/** The copy VS Code made of one of ours (`address`), swapped for a new shell where it is. */
	const replaceCopy = async (copy: vscode.Terminal, address: string) => {
		// The split makes the copy's group the active one. Its tab can come a moment after the
		// terminal, so wait for it (up to 1 s); none means it's not in an editor.
		const hasCopy = (g: vscode.TabGroup) => g.tabs.some((tab) => tab.input instanceof vscode.TabInputTerminal && tab.label === copy.name);
		let group = vscode.window.tabGroups.activeTabGroup;
		for (let i = 0; i < 20 && !hasCopy(group); i++) {
			await new Promise((r) => setTimeout(r, 50));
			group = vscode.window.tabGroups.activeTabGroup;
		}
		const inEditor = hasCopy(group);
		const machine = machineOf(address);
		const cwd = store.rows().find((r) => r.address === address)?.folder;
		try {
			const shell = await terminals.startShell(cwd, machine);
			// Ours first, so the group isn't emptied (and closed) under it.
			terminals.show(shell, 'shell', machine, inEditor ? { viewColumn: group.viewColumn } : { parentTerminal: copy });
		} finally {
			copy.dispose();
		}
	};

	return [
		vscode.window.onDidOpenTerminal((t) => {
			const address = terminals.copyOf(t);
			if (address) {
				replaceCopy(t, address).catch((err: unknown) =>
					void vscode.window.showErrorMessage(`devc Sidebar: split: ${err instanceof Error ? err.message : String(err)}`));
			}
		}),
		vscode.window.onDidChangeActiveTerminal(mark),
		run('devcSidebar.terminal.splitRight', 'right'),
		run('devcSidebar.terminal.splitDown', 'down'),
		run('devcSidebar.terminal.split', 'panel'),
	];
}
