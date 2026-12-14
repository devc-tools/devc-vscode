// herdr-core terminals in VS Code's terminal panel: `hc attach <address>`, one per address, reused
// while open (ctrl+\ detaches; closing the VS Code terminal leaves the herdr-core one running).

import * as vscode from 'vscode';

export class AttachTerminals implements vscode.Disposable {
	private readonly open = new Map<string, vscode.Terminal>();
	private readonly sub: vscode.Disposable;

	constructor(private readonly hcPath: () => string) {
		this.sub = vscode.window.onDidCloseTerminal((t) => {
			for (const [address, term] of this.open) {
				if (term === t) {
					this.open.delete(address);
				}
			}
		});
	}

	show(address: string, label: string, machine: string | null): void {
		let term = this.open.get(address);
		if (!term || term.exitStatus !== undefined) {
			term = vscode.window.createTerminal({
				name: `${label} · ${machine ?? 'this computer'}`,
				shellPath: this.hcPath(),
				shellArgs: ['attach', address],
				iconPath: new vscode.ThemeIcon(machine ? 'vm' : 'terminal'),
				isTransient: true,
			});
			this.open.set(address, term);
		}
		term.show(false);
	}

	dispose(): void {
		this.sub.dispose();
	}
}
