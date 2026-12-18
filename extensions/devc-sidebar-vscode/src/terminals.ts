// herdr-core terminals in VS Code, in an editor tab or the terminal panel (`devcSidebar.terminalLocation`):
// `hc attach <address>`, one per address, reused while open (ctrl+\ detaches; closing the VS Code terminal leaves the herdr-core one running).
// Not transient: VS Code keeps them, where they were, over a reload or restart, running `hc attach` again.

import * as vscode from 'vscode';
import type { HcClient } from './hc';

/** The address a VS Code terminal runs `hc attach <address>` for, from how it was made. */
export function attachedTo(term: vscode.Terminal): string | undefined {
	const o = term.creationOptions as vscode.TerminalOptions;
	const args = Array.isArray(o.shellArgs) ? o.shellArgs : [];
	const exe = (o.shellPath ?? '').split('/').pop();
	return exe === 'hc' && args.length === 2 && args[0] === 'attach' ? args[1] : undefined;
}

/** Where a new terminal opens: the setting's place, or an editor group / beside a panel terminal. */
export type TerminalPlace = vscode.TerminalEditorLocationOptions | vscode.TerminalSplitLocationOptions;

export class AttachTerminals implements vscode.Disposable {
	private readonly open = new Map<string, vscode.Terminal>();
	private readonly sub: vscode.Disposable;

	constructor(private readonly hcPath: () => string, private readonly client: HcClient) {
		// Terminals this window opened before the extension (re)started are still ours.
		for (const t of vscode.window.terminals) {
			this.addressOf(t);
		}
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
		// One opened before the extension last restarted (a reinstall, say): its own arguments say.
		const address = term && attachedTo(term);
		if (address && term.exitStatus === undefined && !this.isOpen(address)) {
			this.open.set(address, term);
		}
		return address;
	}

	/**
	 * The address a terminal VS Code made by copying one of ours attaches to: splitting a
	 * terminal editor copies its launch config, so the copy runs `hc attach` on the same address
	 * while ours is still open.
	 */
	copyOf(term: vscode.Terminal): string | undefined {
		const address = attachedTo(term);
		const ours = address ? this.open.get(address) : undefined;
		return ours && ours !== term && ours.exitStatus === undefined ? address : undefined;
	}

	private isOpen(address: string): boolean {
		const t = this.open.get(address);
		return t !== undefined && t.exitStatus === undefined;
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
				location: place ?? (vscode.workspace.getConfiguration('devcSidebar').get<string>('terminalLocation') === 'panel'
					? vscode.TerminalLocation.Panel
					// The tab group last active, by number: left to VS Code (`Editor`), a new terminal can
					// land in an editor window on another monitor after focus came back to the main one.
					: { viewColumn: vscode.window.tabGroups.activeTabGroup.viewColumn }),
			});
			this.open.set(address, term);
		}
		term.show(false);
	}

	dispose(): void {
		this.sub.dispose();
	}
}
