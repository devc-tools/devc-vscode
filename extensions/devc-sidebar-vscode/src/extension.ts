import * as vscode from 'vscode';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { HcClient, openHcConnect } from './hc';
import type { Grouping, Scope } from './protocol';
import { SidebarView } from './sidebarView';
import { Store } from './store';
import { AttachTerminals } from './terminals';

/**
 * `devcSidebar.hcPath`; the default `hc` falls back to `~/.local/bin/hc` when it is not on the
 * extension host's PATH (a Mac VS Code started from the Dock has a short PATH).
 */
export function resolveHcPath(setting: string, env: NodeJS.ProcessEnv = process.env, exists = existsSync): string {
	if (setting !== 'hc') {
		return setting;
	}
	const onPath = (env.PATH ?? '').split(delimiter).some((dir) => dir && exists(join(dir, 'hc')));
	const local = join(homedir(), '.local', 'bin', 'hc');
	return !onPath && exists(local) ? local : 'hc';
}

export function activate(context: vscode.ExtensionContext): void {
	const hcPath = () => resolveHcPath(vscode.workspace.getConfiguration('devcSidebar').get<string>('hcPath') || 'hc');
	const client = new HcClient(openHcConnect(hcPath()));
	const terminals = new AttachTerminals(hcPath);
	let view: SidebarView | undefined;
	const store = new Store(client, openHcConnect(hcPath()), {
		changed: () => view?.changed(),
		health: (why) => view?.setError(why ? `herdr-core: ${why}` : null),
	});
	view = new SidebarView(context.extensionUri, context.globalState, context.workspaceState, store, client, terminals);

	const readFolders = () => store.setWorkspaceFolders(
		(vscode.workspace.workspaceFolders ?? []).filter((f) => f.uri.scheme === 'file').map((f) => f.uri.fsPath));
	readFolders();

	const group = (g: Grouping) => () => view?.setGroup(g);
	const scope = (s: Scope) => () => view?.setScope(s);
	context.subscriptions.push(
		vscode.window.registerWebviewViewProvider('devcSidebar.cards', view, { webviewOptions: { retainContextWhenHidden: false } }),
		vscode.commands.registerCommand('devcSidebar.refresh', () => store.refresh()),
		vscode.commands.registerCommand('devcSidebar.group.none', group('none')),
		vscode.commands.registerCommand('devcSidebar.group.machine', group('machine')),
		vscode.commands.registerCommand('devcSidebar.group.repo', group('repo')),
		vscode.commands.registerCommand('devcSidebar.scope.all', scope('all')),
		vscode.commands.registerCommand('devcSidebar.scope.workspace', scope('workspace')),
		vscode.workspace.onDidChangeWorkspaceFolders(readFolders),
		view,
		terminals,
		{ dispose: () => { store.dispose(); client.close(); } },
	);
}

export function deactivate(): void {}
