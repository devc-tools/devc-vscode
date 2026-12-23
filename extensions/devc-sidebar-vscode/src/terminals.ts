// herdr-core terminals in VS Code, in an editor tab or the terminal panel (`devcSidebar.terminalLocation`):
// `hc attach <address>`, one per address, reused while open (ctrl+\ detaches; closing the VS Code terminal leaves the herdr-core one running).
// Not transient: VS Code keeps them, where they were, over a reload or restart, running `hc attach` again.

import { execFile } from 'node:child_process';
import * as vscode from 'vscode';
import type { HcClient } from './hc';

/** The address a VS Code terminal runs `hc attach <address>` for, from how it was made. */
export function attachedTo(term: vscode.Terminal): string | undefined {
	const o = term.creationOptions as vscode.TerminalOptions;
	const args = Array.isArray(o.shellArgs) ? o.shellArgs : [];
	const exe = (o.shellPath ?? '').split('/').pop();
	return exe === 'hc' && args.length === 2 && args[0] === 'attach' ? args[1] : undefined;
}

/** The address in a process's command line (`ps -o args=`) when it is `hc attach <address>`. */
export function attachedArgs(args: string): string | undefined {
	return /(?:^|\/)hc attach (\S+)\s*$/.exec(args.trim())?.[1];
}

/** A process's command line on this computer, or '' (gone, or no ps). */
function commandLine(pid: number): Promise<string> {
	return new Promise((resolve) => {
		execFile('ps', ['-o', 'args=', '-p', String(pid)], { timeout: 5000 }, (err, stdout) => resolve(err ? '' : stdout));
	});
}

/** Where a new terminal opens: the setting's place, or an editor group / beside a panel terminal. */
export type TerminalPlace = vscode.TerminalEditorLocationOptions | vscode.TerminalSplitLocationOptions;

export class AttachTerminals implements vscode.Disposable {
	private readonly open = new Map<string, vscode.Terminal>();
	private readonly subs: vscode.Disposable[];
	private readonly resolved = new vscode.EventEmitter<void>();
	/** Fires when a terminal VS Code restored turns out to be ours (see `resolve`). */
	readonly onDidResolve = this.resolved.event;

	constructor(private readonly hcPath: () => string, private readonly client: HcClient) {
		// Terminals this window opened before the extension (re)started are still ours.
		for (const t of vscode.window.terminals) {
			this.adopt(t);
		}
		this.subs = [
			vscode.window.onDidOpenTerminal((t) => this.adopt(t)),
			vscode.window.onDidCloseTerminal((t) => {
				for (const [address, term] of this.open) {
					if (term === t) {
						this.open.delete(address);
					}
				}
			}),
		];
	}

	/** Takes a terminal in as ours if it runs `hc attach`: by how it was made, else by its process. */
	private adopt(t: vscode.Terminal): void {
		if (!this.addressOf(t)) {
			void this.resolve(t);
		}
	}

	/**
	 * A terminal VS Code restored (a reload or restart) comes back with no launch config, so its
	 * arguments can't say; its process is still `hc attach <address>` (reattached, or started again).
	 */
	private async resolve(t: vscode.Terminal): Promise<void> {
		const pid = await t.processId;
		const address = pid ? attachedArgs(await commandLine(pid)) : undefined;
		if (address && t.exitStatus === undefined && !this.isOpen(address)) {
			this.open.set(address, t);
			this.resolved.fire();
		}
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

	/** A new herdr-core shell, not attached yet (typing `line` into it, if given): its address. */
	async startShell(cwd: string | undefined, machine: string | null, line?: string): Promise<string> {
		const r = await this.client.call<{ address: string }>('terminal.run', { cwd, no_parent: true, ...(line ? { line } : {}), ...(machine ? { on: machine } : {}) });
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
		for (const s of this.subs) {
			s.dispose();
		}
		this.resolved.dispose();
	}
}
