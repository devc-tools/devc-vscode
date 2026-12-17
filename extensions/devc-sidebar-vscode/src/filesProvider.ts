// `hc-files://<machine>/<absolute path>`: a herdr-core machine's files in VS Code, over HcFiles.
// Any URI of the scheme reaches this provider, so a machine herdr-core has not added is refused
// before anything runs. `watch` does nothing; ChangePoller re-reads open editors instead.
// ChangePoller is ported from remote-files-vscode/src/remoteFs.ts at f4900e3; maintained separately.

import * as vscode from 'vscode';
import { type Entry, type FileInfo, FsFailure, type HcFiles } from './hcFiles';

export const FILES_SCHEME = 'hc-files';

export function machineUri(machine: string, path: string): vscode.Uri {
	return vscode.Uri.from({ scheme: FILES_SCHEME, authority: machine, path: path || '/' });
}

function fileType(e: Entry): vscode.FileType {
	const t = e.type === 'dir' ? vscode.FileType.Directory : e.type === 'file' ? vscode.FileType.File : vscode.FileType.Unknown;
	return e.link ? t | vscode.FileType.SymbolicLink : t;
}

function fsError(err: unknown, uri: vscode.Uri): Error {
	if (!(err instanceof FsFailure)) {
		return err instanceof Error ? err : new Error(String(err));
	}
	switch (err.kind) {
		case 'not_found': return vscode.FileSystemError.FileNotFound(uri);
		case 'exists': return vscode.FileSystemError.FileExists(uri);
		case 'no_permission': return vscode.FileSystemError.NoPermissions(uri);
		case 'not_dir': return vscode.FileSystemError.FileNotADirectory(uri);
		case 'is_dir': return vscode.FileSystemError.FileIsADirectory(uri);
		case 'unavailable': return vscode.FileSystemError.Unavailable(`${uri.authority}: ${err.message}`);
		default: return new Error(err.message);
	}
}

export interface MachineSource {
	/** Settles when the machines herdr-core has are known (a restored editor reads early). */
	readonly machinesKnown: Promise<void>;
	/** The machine's name as herdr-core has it, matched in any case; undefined if it has none. */
	machineNamed(name: string): string | undefined;
}

export class HcFileSystemProvider implements vscode.FileSystemProvider {
	private readonly emitter = new vscode.EventEmitter<vscode.FileChangeEvent[]>();
	readonly onDidChangeFile = this.emitter.event;

	constructor(private readonly files: HcFiles, private readonly machines: MachineSource) {}

	watch(): vscode.Disposable {
		return new vscode.Disposable(() => { /* polled */ });
	}

	/** Tells VS Code to read the file again (an open editor reloads). */
	refresh(uri: vscode.Uri): void {
		this.emitter.fire([{ type: vscode.FileChangeType.Changed, uri }]);
	}

	async stat(uri: vscode.Uri): Promise<vscode.FileStat> {
		const info = await this.do(uri, (m, p) => this.files.stat(m, p));
		return { type: fileType(info), ctime: info.mtime, mtime: info.mtime, size: info.size };
	}

	async readDirectory(uri: vscode.Uri): Promise<[string, vscode.FileType][]> {
		const list = await this.do(uri, (m, p) => this.files.list(m, p));
		return list.map(([name, e]) => [name, fileType(e)]);
	}

	readFile(uri: vscode.Uri): Promise<Uint8Array> {
		return this.do(uri, (m, p) => this.files.read(m, p));
	}

	async writeFile(uri: vscode.Uri, content: Uint8Array, options: { create: boolean; overwrite: boolean }): Promise<void> {
		const existing = await this.tryStat(uri);
		if (existing?.type === 'dir') {
			throw vscode.FileSystemError.FileIsADirectory(uri);
		}
		if (!existing && !options.create) {
			throw vscode.FileSystemError.FileNotFound(uri);
		}
		if (existing && !options.overwrite) {
			throw vscode.FileSystemError.FileExists(uri);
		}
		await this.do(uri, (m, p) => this.files.write(m, p, content));
		this.emitter.fire([{ type: existing ? vscode.FileChangeType.Changed : vscode.FileChangeType.Created, uri }]);
	}

	async createDirectory(uri: vscode.Uri): Promise<void> {
		await this.do(uri, (m, p) => this.files.mkdir(m, p));
		this.emitter.fire([{ type: vscode.FileChangeType.Created, uri }]);
	}

	async delete(uri: vscode.Uri, options: { recursive: boolean }): Promise<void> {
		if (!(await this.tryStat(uri))) {
			throw vscode.FileSystemError.FileNotFound(uri);
		}
		await this.do(uri, (m, p) => this.files.remove(m, p, options.recursive));
		this.emitter.fire([{ type: vscode.FileChangeType.Deleted, uri }]);
	}

	async rename(oldUri: vscode.Uri, newUri: vscode.Uri, options: { overwrite: boolean }): Promise<void> {
		if (oldUri.authority.toLowerCase() !== newUri.authority.toLowerCase()) {
			throw vscode.FileSystemError.NoPermissions('Cannot move files between machines');
		}
		if (!(await this.tryStat(oldUri))) {
			throw vscode.FileSystemError.FileNotFound(oldUri);
		}
		const target = await this.tryStat(newUri);
		if (target && !options.overwrite) {
			throw vscode.FileSystemError.FileExists(newUri);
		}
		if (target?.type === 'dir') {
			// mv would move into it.
			await this.do(newUri, (m, p) => this.files.remove(m, p, true));
		}
		await this.do(oldUri, (m, p) => this.files.move(m, p, newUri.path));
		this.emitter.fire([{ type: vscode.FileChangeType.Deleted, uri: oldUri }, { type: vscode.FileChangeType.Created, uri: newUri }]);
	}

	private async tryStat(uri: vscode.Uri): Promise<FileInfo | undefined> {
		try {
			return await this.do(uri, (m, p) => this.files.stat(m, p));
		} catch (err) {
			if (err instanceof vscode.FileSystemError && err.code === 'FileNotFound') {
				return undefined;
			}
			throw err;
		}
	}

	private async do<T>(uri: vscode.Uri, op: (machine: string, path: string) => Promise<T>): Promise<T> {
		await Promise.race([this.machines.machinesKnown, new Promise((r) => setTimeout(r, 10000))]);
		const machine = uri.authority ? this.machines.machineNamed(uri.authority) : undefined;
		if (!machine) {
			throw vscode.FileSystemError.Unavailable(`herdr-core has no machine named ${uri.authority || '(none)'}`);
		}
		try {
			return await op(machine, uri.path || '/');
		} catch (err) {
			throw fsError(err, uri);
		}
	}
}

export const CHANGE_POLL_MS = 5000;

/**
 * Agents edit these files while they are open, and `watch` is a no-op, so every 5 s each open
 * `hc-files` document is `stat`ed; an `mtime` or `size` that differs from the last seen one fires
 * `Changed`, and VS Code reloads a clean editor (a dirty one gets its usual conflict prompt on save).
 */
export class ChangePoller implements vscode.Disposable {
	private readonly seen = new Map<string, { mtime: number; size: number }>();
	private readonly timer: ReturnType<typeof setInterval>;
	private readonly listeners: vscode.Disposable[];
	private polling = false;

	constructor(private readonly provider: HcFileSystemProvider) {
		this.timer = setInterval(() => void this.poll(), CHANGE_POLL_MS);
		this.listeners = [
			// The first stat is what later ones compare with: as early as possible.
			vscode.workspace.onDidOpenTextDocument((d) => {
				if (d.uri.scheme === FILES_SCHEME) {
					void this.poll();
				}
			}),
			vscode.workspace.onDidCloseTextDocument((d) => this.seen.delete(d.uri.toString())),
		];
	}

	private open(): vscode.Uri[] {
		return vscode.workspace.textDocuments.map((d) => d.uri).filter((u) => u.scheme === FILES_SCHEME);
	}

	private async poll(): Promise<void> {
		if (this.polling) {
			return;
		}
		this.polling = true;
		try {
			await Promise.all(this.open().map(async (uri) => {
				const key = uri.toString();
				let stat: vscode.FileStat;
				try {
					stat = await this.provider.stat(uri);
				} catch {
					return; // Gone or unreachable for now: the next pass looks again.
				}
				if (!this.open().some((u) => u.toString() === key)) {
					return;
				}
				const last = this.seen.get(key);
				this.seen.set(key, { mtime: stat.mtime, size: stat.size });
				if (last && (last.mtime !== stat.mtime || last.size !== stat.size)) {
					this.provider.refresh(uri);
				}
			}));
		} finally {
			this.polling = false;
		}
	}

	dispose(): void {
		clearInterval(this.timer);
		for (const l of this.listeners) {
			l.dispose();
		}
	}
}
