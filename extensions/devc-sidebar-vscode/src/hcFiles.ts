// A machine's files through herdr-core: `machine.exec` runs POSIX sh and coreutils there (stat,
// listing, cat, mkdir, rm, mv) and `file.write` writes (whole, atomically, keeping the mode).
// `file.read` is not used: it refuses files that are not text. Commands work with GNU and BSD
// coreutils (a Mac reached over SSH). Every call names its machine (null: herdr-core's own, which
// tests use; the sidebar opens this computer's files as `file:`). No `vscode` import.

import { HcError, type HcExecResult } from './hc';

/** herdr-core's limit on `machine.exec` stdout and `file.write` data. */
export const MAX_BYTES = 8 * 1024 * 1024;

export type HcCall = <T>(method: string, params: object) => Promise<T>;

export type EntryType = 'file' | 'dir' | 'other';

export interface Entry {
	type: EntryType;
	/** A symbolic link; `type` is its target's (`other` when broken). */
	link: boolean;
}

export interface FileInfo extends Entry {
	size: number;
	/** ms since the epoch, 1 s resolution */
	mtime: number;
}

/** What a failed operation means, as a FileSystemError would say it. */
export type FailureKind = 'not_found' | 'exists' | 'no_permission' | 'not_dir' | 'is_dir' | 'unavailable' | 'too_large' | 'other';

export class FsFailure extends Error {
	constructor(message: string, readonly kind: FailureKind) {
		super(message);
		this.name = 'FsFailure';
	}
}

// $1 is the path. The flavor is tested on `/` so a missing file's error is stat's own.
const STAT = `l=0; [ -L "$1" ] && l=1
if stat -c %s / >/dev/null 2>&1; then s=$(stat -L -c '%F|%s|%Y' -- "$1") || exit 1
else s=$(stat -L -f '%HT|%z|%m' -- "$1") || exit 1; fi
printf '%s|%s\\n' "$l" "$s"`;

// $1 is the folder (absolute). Each entry is `<type>/<name>` and a NUL: [l]d, [l]f or [l]o.
// The format holds backslash-zero, not a NUL, which argv can't carry.
const LIST = `cd "$1" || exit 1
for f in * .[!.]* ..?*; do
  if [ -L "$f" ]; then t=l; elif [ -e "$f" ]; then t=; else continue; fi
  if [ -d "$f" ]; then t=\${t}d; elif [ -f "$f" ]; then t=\${t}f; else t=\${t}o; fi
  printf '%s/%s\\0' "$t" "$f"
done`;

// $1 is the path: a real folder with rmdir (it must be empty), anything else with rm.
const REMOVE_ONE = `if [ -d "$1" ] && [ ! -L "$1" ]; then rmdir -- "$1"; else rm -f -- "$1"; fi`;

/** `stat`'s type word, GNU (`%F`) or BSD (`%HT`). */
function typeOf(word: string): EntryType {
	const w = word.trim().toLowerCase();
	if (w === 'directory') {
		return 'dir';
	}
	return w === 'regular file' || w === 'regular empty file' ? 'file' : 'other';
}

/** {@link STAT}'s line: `<link 0|1>|<type>|<size>|<mtime s>`. */
export function parseStat(out: string): FileInfo {
	const parts = out.trim().split('|');
	if (parts.length < 4) {
		throw new FsFailure(`unexpected stat output: ${out.trim()}`, 'other');
	}
	const [link, type, size, mtime] = parts;
	const t = typeOf(type);
	return { type: t, link: link === '1', size: t === 'dir' ? 0 : Number(size) || 0, mtime: (Number(mtime) || 0) * 1000 };
}

/** {@link LIST}'s output: names and their entries, in the shell's order. */
export function parseList(out: Buffer | string): [string, Entry][] {
	const text = typeof out === 'string' ? out : out.toString('utf8');
	const result: [string, Entry][] = [];
	for (const item of text.split('\0')) {
		const slash = item.indexOf('/');
		if (slash < 1) {
			continue;
		}
		const code = item.slice(0, slash);
		const name = item.slice(slash + 1);
		if (!name || name === '.' || name === '..') {
			continue;
		}
		const link = code.startsWith('l');
		const t = code.slice(link ? 1 : 0);
		result.push([name, { type: t === 'd' ? 'dir' : t === 'f' ? 'file' : 'other', link }]);
	}
	return result;
}

/** A failed command's stderr (or herdr-core's error) as the failure it means. */
export function failureOf(message: string): FsFailure {
	const msg = message.trim() || 'command failed';
	const kind: FailureKind = /no such file or directory|not_found/i.test(msg) ? 'not_found'
		: /permission denied|operation not permitted|read-only file system/i.test(msg) ? 'no_permission'
			: /not a directory/i.test(msg) ? 'not_dir'
				: /is a directory/i.test(msg) ? 'is_dir'
					: /file exists|directory not empty/i.test(msg) ? 'exists'
						: 'other';
	return new FsFailure(msg, kind);
}

/** herdr-core's own failure (the machine, not the file) as one. */
function hcFailure(err: unknown): FsFailure {
	if (err instanceof HcError) {
		if (['machine_unknown', 'unavailable', 'needs_update', 'lost', 'incompatible'].includes(err.kind)) {
			return new FsFailure(err.message, 'unavailable');
		}
		return failureOf(`${err.message} ${err.kind}`);
	}
	return new FsFailure(err instanceof Error ? err.message : String(err), 'unavailable');
}

export class HcFiles {
	constructor(private readonly call: HcCall) {}

	async stat(machine: string | null, path: string): Promise<FileInfo> {
		return parseStat((await this.run(machine, ['sh', '-c', STAT, 'sh', path])).toString('utf8'));
	}

	async list(machine: string | null, path: string): Promise<[string, Entry][]> {
		return parseList(await this.run(machine, ['sh', '-c', LIST, 'sh', path]));
	}

	async read(machine: string | null, path: string): Promise<Buffer> {
		return this.run(machine, ['cat', '--', path], 120);
	}

	async write(machine: string | null, path: string, data: Uint8Array): Promise<void> {
		if (data.byteLength > MAX_BYTES) {
			throw new FsFailure(`${path} is over 8 MB, more than herdr-core writes`, 'too_large');
		}
		try {
			await this.call('file.write', { path, data: Buffer.from(data).toString('base64'), ...on(machine) });
		} catch (err) {
			throw hcFailure(err);
		}
	}

	async mkdir(machine: string | null, path: string): Promise<void> {
		await this.run(machine, ['mkdir', '--', path]);
	}

	/** `recursive`: the folder and everything in it. */
	async remove(machine: string | null, path: string, recursive: boolean): Promise<void> {
		await this.run(machine, recursive ? ['rm', '-rf', '--', path] : ['sh', '-c', REMOVE_ONE, 'sh', path]);
	}

	async move(machine: string | null, from: string, to: string): Promise<void> {
		await this.run(machine, ['mv', '-f', '--', from, to]);
	}

	/** stdout; a nonzero exit, a timeout or cut output throws. */
	private async run(machine: string | null, argv: string[], timeout = 30): Promise<Buffer> {
		let r: HcExecResult & { truncated?: boolean };
		try {
			r = await this.call<HcExecResult & { truncated?: boolean }>('machine.exec', { argv, timeout, ...on(machine) });
		} catch (err) {
			throw hcFailure(err);
		}
		const stdout = Buffer.from(r.stdout ?? '', 'base64');
		if (r.timed_out) {
			throw new FsFailure(`${argv[0]} took longer than ${timeout} s`, 'unavailable');
		}
		if (r.code !== 0) {
			throw failureOf(Buffer.from(r.stderr ?? '', 'base64').toString('utf8') || `${argv[0]} failed (${r.code ?? 'signal'})`);
		}
		if (r.truncated) {
			throw new FsFailure('over 8 MB, more than herdr-core reads', 'too_large');
		}
		return stdout;
	}
}

const on = (machine: string | null): { on?: string } => machine ? { on: machine } : {};
