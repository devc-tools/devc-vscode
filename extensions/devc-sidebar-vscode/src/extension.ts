import * as vscode from 'vscode';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { registerFilesCommands } from './filesCommands';
import { ChangePoller, FILES_SCHEME, HcFileSystemProvider } from './filesProvider';
import { FilesView } from './filesView';
import { FrontCard } from './front';
import { GIT_SCHEME, GitContent } from './gitActions';
import { HcClient, HcPool, openHcConnect } from './hc';
import { HcFiles } from './hcFiles';
import { ImagePaste } from './imagePaste';
import type { Grouping, Scope } from './protocol';
import { SidebarView } from './sidebarView';
import { GitScm } from './scm';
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
	// Background `machine.exec`s (git, discovery) run side by side on connections of their own.
	const execPool = new HcPool(() => openHcConnect(hcPath()), 4);
	const store = new Store(client, openHcConnect(hcPath()), {
		changed: () => {
			view?.changed();
			title?.changed();
		},
		health: (why) => view?.setError(why ? `herdr-core: ${why}` : null),
	}, execPool);
	view = new SidebarView(context.extensionUri, context.globalState, context.workspaceState, store, client, terminals);
	const files = new FilesView(context.workspaceState, store, () => view?.push());
	view.files = files;
	const tree = vscode.window.createTreeView('devcSidebar.files', { treeDataProvider: files, showCollapseAll: true, canSelectMany: true });
	files.attach(tree);
	// The window title names the card in front (`devcSidebar.windowTitle`, saved workspaces only).
	// The card in front (focused terminal, or the active tab's file): outlined in Repos, named in the title.
	const front = new FrontCard(store, terminals);
	title = new WindowTitle(store, front, context.workspaceState);
	let frontTimer: ReturnType<typeof setTimeout> | undefined;
	const outlineFront = () => {
		const s = front.source();
		if (s.kind === 'card') {
			view?.activateCard(s.card.key);
		}
	};
	const followFront = front.onDidChange(() => {
		clearTimeout(frontTimer);
		frontTimer = setTimeout(outlineFront, 100);
	});
	// After a reload: the editor in front picks the first active card, once cards are known (a
	// restored terminal is matched later, and outlines its card then: see onDidResolve).
	view.onFirstDraw = outlineFront;
	const gitContent = new GitContent(store);
	const scm = new GitScm(store, gitContent, terminals, context.workspaceState);
	view.openChanges = (t) => scm.open(t);
	const hcFiles = new HcFiles((method, params) => client.call(method, params));
	const fs = new HcFileSystemProvider(hcFiles, store);

	// Background fetch follows VS Code's own: git.autofetch on, every git.autofetchPeriod seconds.
	const readAutoFetch = () => {
		const git = vscode.workspace.getConfiguration('git');
		const on = git.get<boolean | string>('autofetch');
		const period = git.get<number>('autofetchPeriod') ?? 180;
		store.setAutoFetch(on === true || on === 'all' ? Math.max(period, 30) * 1000 : null);
	};
	readAutoFetch();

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
		vscode.workspace.onDidChangeConfiguration((e) => {
			if (e.affectsConfiguration('git.autofetch') || e.affectsConfiguration('git.autofetchPeriod')) {
				readAutoFetch();
			}
		}),
		vscode.workspace.registerFileSystemProvider(FILES_SCHEME, fs, { isCaseSensitive: true }),
		vscode.workspace.registerTextDocumentContentProvider(GIT_SCHEME, gitContent),
		gitContent,
		scm,
		new ChangePoller(fs),
		tree,
		files,
		...registerFilesCommands(files, terminals),
		...registerSplitCommands(terminals, store),
		front,
		followFront,
		{ dispose: () => clearTimeout(frontTimer) },
		view,
		title,
		terminals,
		new ImagePaste(terminals, client, hcFiles),
		{ dispose: () => { store.dispose(); client.close(); execPool.close(); } },
	);
}

export function deactivate(): void {}
