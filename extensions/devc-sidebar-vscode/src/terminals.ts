// herdr-core terminals in VS Code, in an editor tab or the terminal panel (`devcSidebar.terminalLocation`):
// `hc attach <address>`, one per address, reused while open (ctrl+\ detaches; closing the VS Code terminal leaves the herdr-core one running).

import * as vscode from 'vscode';
import type { HcClient } from './hc';

/** Where a new terminal opens: the setting's place, or an editor group / beside a panel terminal. */
export type TerminalPlace = vscode.TerminalEditorLocationOptions | vscode.TerminalSplitLocationOptions;

export class AttachTerminals implements vscode.Disposable {
	private readonly open = new Map<string, vscode.Terminal>();
	private readonly sub: vscode.Disposable;

	constructor(private readonly hcPath: () => string, private readonly client: HcClient) {
		this.sub = vscode.window.onDidCloseTerminal((t) => {
			for (const [address, term] of this.open) {
				if (term === t) {
					this.open.delete(address);
				}
			}
		});
	}

	/** The herdr-core terminal a VS Code terminal is attached to. */
	addressOf(term: vscode.Terminal | undefined): string | undefined {
		for (const [address, t] of this.open) {
			if (t === term) {
				return address;
			}
		}
		return undefined;
	}

	/** A new shell in `cwd` on `machine` (null: this computer), attached here. */
	async runShell(cwd: string | undefined, machine: string | null, place?: TerminalPlace): Promise<void> {
		this.show(await this.startShell(cwd, machine), 'shell', machine, place);
	}

	/** A new herdr-core shell, not attached yet: its address. */
	async startShell(cwd: string | undefined, machine: string | null): Promise<string> {
		const r = await this.client.call<{ address: string }>('terminal.run', { cwd, no_parent: true, ...(machine ? { on: machine } : {}) });
		// A machine's terminal comes back as `t3` from its core: address it through ours.
		return machine && !r.address.includes('/') ? `${machine}/${r.address}` : r.address;
	}

	show(address: string, label: string, machine: string | null, place?: TerminalPlace): void {
		let term = this.open.get(address);
		if (!term || term.exitStatus !== undefined) {
			term = vscode.window.createTerminal({
				name: `${label} · ${machine ?? 'this computer'}`,
				shellPath: this.hcPath(),
				shellArgs: ['attach', address],
				iconPath: new vscode.ThemeIcon(machine ? 'vm' : 'terminal'),
				isTransient: true,
				location: place ?? (vscode.workspace.getConfiguration('devcSidebar').get<string>('terminalLocation') === 'panel'
					? vscode.TerminalLocation.Panel
					: vscode.TerminalLocation.Editor),
			});
			this.open.set(address, term);
		}
		term.show(false);
	}

	dispose(): void {
		this.sub.dispose();
	}
}
