// Split a devc Sidebar terminal: a new herdr-core shell in the same working folder, on the same
// machine. In an editor, Split Right / Split Down open it in a new editor group beside or below;
// in the panel, VS Code splits side by side only (Split). `devcSidebar.hcTerminal` says whether
// the active terminal is one of ours, for the terminal context menu.

import * as vscode from 'vscode';
import { machineOf } from './model';
import type { Store } from './store';
import type { AttachTerminals } from './terminals';

type How = 'right' | 'down' | 'panel';

export function registerSplitCommands(terminals: AttachTerminals, store: Store): vscode.Disposable[] {
	const mark = (t: vscode.Terminal | undefined) =>
		void vscode.commands.executeCommand('setContext', 'devcSidebar.hcTerminal', terminals.addressOf(t) !== undefined);
	mark(vscode.window.activeTerminal);

	const split = async (how: How) => {
		const t = vscode.window.activeTerminal;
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

	const run = (id: string, how: How) => vscode.commands.registerCommand(id, async () => {
		try {
			await split(how);
		} catch (err) {
			void vscode.window.showErrorMessage(`devc Sidebar: ${err instanceof Error ? err.message : String(err)}`);
		}
	});

	return [
		vscode.window.onDidChangeActiveTerminal(mark),
		run('devcSidebar.terminal.splitRight', 'right'),
		run('devcSidebar.terminal.splitDown', 'down'),
		run('devcSidebar.terminal.split', 'panel'),
	];
}
