// The Files view's commands: follow / pin, refresh, and file operations through
// vscode.workspace.fs (so `file:` and `hc-files:` behave the same).

import * as posix from 'node:path/posix';
import * as vscode from 'vscode';
import type { FilesNode, FilesView } from './filesView';
import type { AttachTerminals } from './terminals';

const message = (err: unknown): string => err instanceof Error ? err.message : String(err);

/** A name typed for a new or renamed entry: one path segment. */
function nameProblem(value: string): string | undefined {
	const v = value.trim();
	if (!v) {
		return 'Type a name';
	}
	return v.includes('/') || v === '.' || v === '..' ? 'A name, not a path' : undefined;
}

export function registerFilesCommands(files: FilesView, terminals: AttachTerminals): vscode.Disposable[] {
	const run = (id: string, fn: (...args: never[]) => unknown) => vscode.commands.registerCommand(id, async (...args: never[]) => {
		try {
			await fn(...args);
		} catch (err) {
			void vscode.window.showErrorMessage(`devc Sidebar: ${message(err)}`);
		}
	});

	const create = async (node: FilesNode | undefined, folder: boolean) => {
		const dir = files.folderOf(node);
		if (!dir) {
			return;
		}
		const name = await vscode.window.showInputBox({
			title: folder ? 'New Folder' : 'New File',
			prompt: `In ${dir.scheme === 'file' ? dir.fsPath : dir.path}`,
			validateInput: nameProblem,
		});
		if (!name) {
			return;
		}
		const uri = dir.with({ path: posix.join(dir.path, name.trim()) });
		if (folder) {
			await vscode.workspace.fs.createDirectory(uri);
		} else {
			// workspace.fs.writeFile would empty a file that is there.
			const exists = await Promise.resolve(vscode.workspace.fs.stat(uri)).then(() => true, () => false);
			if (exists) {
				throw new Error(`${name.trim()} already exists`);
			}
			await vscode.workspace.fs.writeFile(uri, new Uint8Array());
			await vscode.commands.executeCommand('vscode.open', uri);
		}
		files.refresh();
	};

	return [
		run('devcSidebar.files.pin', () => files.setFollow(false)),
		run('devcSidebar.files.follow', () => files.setFollow(true)),
		run('devcSidebar.files.refresh', () => files.refresh()),
		// A shell in the folder (a file's folder; the root from the title bar), on the card's machine.
		run('devcSidebar.files.newTerminal', async (node?: FilesNode) => {
			const dir = files.folderOf(node);
			const where = dir && files.machinePathOf(dir);
			if (where) {
				await terminals.runShell(where.path, where.machine);
			}
		}),
		run('devcSidebar.files.newFile', (node?: FilesNode) => create(node, false)),
		run('devcSidebar.files.newFolder', (node?: FilesNode) => create(node, true)),
		run('devcSidebar.files.rename', async (node?: FilesNode) => {
			// Places' folders are the machine's, not the tree's to rename.
			if (node?.kind !== 'entry' || node.place) {
				return;
			}
			const old = posix.basename(node.uri.path);
			const name = await vscode.window.showInputBox({
				title: `Rename ${old}`,
				value: old,
				valueSelection: [0, old.lastIndexOf('.') > 0 ? old.lastIndexOf('.') : old.length],
				validateInput: nameProblem,
			});
			if (!name || name.trim() === old) {
				return;
			}
			await vscode.workspace.fs.rename(node.uri, node.uri.with({ path: posix.join(posix.dirname(node.uri.path), name.trim()) }), { overwrite: false });
			files.refresh();
		}),
		run('devcSidebar.files.delete', async (node?: FilesNode, selected?: FilesNode[]) => {
			const targets = (selected?.length ? selected : node ? [node] : [])
				.filter((n): n is Extract<FilesNode, { kind: 'entry' }> => n.kind === 'entry' && !n.place);
			if (!targets.length) {
				return;
			}
			const local = targets.every((n) => n.uri.scheme === 'file');
			const what = targets.length === 1 ? posix.basename(targets[0].uri.path) : `${targets.length} items`;
			const yes = await vscode.window.showWarningMessage(`Delete ${what}?`, {
				modal: true,
				detail: local ? 'They go to the trash.' : 'Files on another machine are deleted for good: this cannot be undone.',
			}, 'Delete');
			if (yes !== 'Delete') {
				return;
			}
			for (const n of targets) {
				await vscode.workspace.fs.delete(n.uri, { recursive: true, useTrash: n.uri.scheme === 'file' });
			}
			files.refresh();
		}),
		run('devcSidebar.files.copyPath', async (node?: FilesNode) => {
			const uri = node?.kind === 'entry' ? node.uri : files.rootUri;
			if (uri) {
				await vscode.env.clipboard.writeText(uri.scheme === 'file' ? uri.fsPath : uri.path);
			}
		}),
		run('devcSidebar.files.openFolder', async () => {
			const root = files.rootUri;
			if (root?.scheme === 'file') {
				await vscode.commands.executeCommand('vscode.openFolder', root, { forceNewWindow: true });
			}
		}),
	];
}
