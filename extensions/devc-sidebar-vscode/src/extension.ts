import * as vscode from 'vscode';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { registerFilesCommands } from './filesCommands';
import { ChangePoller, FILES_SCHEME, HcFileSystemProvider } from './filesProvider';
import { FilesView } from './filesView';
import { HcClient, openHcConnect } from './hc';
import { HcFiles } from './hcFiles';
import type { Grouping, Scope } from './protocol';
import { SidebarView } from './sidebarView';
import { registerSplitCommands } from './splitCommands';
import { Store } from './store';
import { AttachTerminals } from './terminals';
import { WindowTitle } from './windowTitle';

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
	const terminals = new AttachTerminals(hcPath, client);
	let view: SidebarView | undefined;
	let title: WindowTitle | undefined;
	const store = new Store(client, openHcConnect(hcPath()), {
		changed: () => {
			view?.changed();
			title?.changed();
		},
		health: (why) => view?.setError(why ? `herdr-core: ${why}` : null),
	});
	view = new SidebarView(context.extensionUri, context.globalState, context.workspaceState, store, client, terminals);
	const files = new FilesView(context.workspaceState, store, () => view?.push());
	view.files = files;
	const tree = vscode.window.createTreeView('devcSidebar.files', { treeDataProvider: files, showCollapseAll: true, canSelectMany: true });
	files.attach(tree);
	// The window title names the card in front (`devcSidebar.windowTitle`, saved workspaces only).
	title = new WindowTitle(store, terminals, context.workspaceState);
	const fs = new HcFileSystemProvider(new HcFiles((method, params) => client.call(method, params)), store);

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
		vscode.workspace.registerFileSystemProvider(FILES_SCHEME, fs, { isCaseSensitive: true }),
		new ChangePoller(fs),
		tree,
		files,
		...registerFilesCommands(files, terminals),
		...registerSplitCommands(terminals, store),
		// Focusing a terminal tab makes its card the active one.
		vscode.window.onDidChangeActiveTerminal((t) => {
			const address = terminals.addressOf(t);
			if (address) {
				view?.activateRow(address);
			}
		}),
		view,
		title,
		terminals,
		{ dispose: () => { store.dispose(); client.close(); } },
	);
}

export function deactivate(): void {}
