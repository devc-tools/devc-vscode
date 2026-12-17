// A folder's git, read on its machine through herdr-core's `machine.exec` (never on this computer
// for a sandbox's folder): the repo it belongs to (by its common git dir, so a linked worktree is
// the same repo as its main checkout), branch, ahead/behind and how many changes are uncommitted.
// Ported from herdr-app/mods/devc-sidebar/git.js at 8e804b9; maintained separately. No `vscode` import.

import { basename, type GitInfo } from './model';

export interface ExecOutput {
	code: number | null;
	stdout: string;
	stderr: string;
}
/** Runs argv in cwd on machine (null: this computer). */
export type Exec = (argv: string[], cwd: string, machine: string | null, timeoutSeconds: number) => Promise<ExecOutput>;

/** A repo's name from its common git dir: the folder holding .git, a bare repo's own name, or the folder holding `.bare`. */
export function repoName(common: string): string {
	const c = common.replace(/\/+$/, '');
	if (c.endsWith('/.git')) {
		return basename(c.slice(0, -5));
	}
	const own = basename(c);
	return own === '.bare' ? basename(c.slice(0, -own.length - 1)) : own.replace(/\.git$/, '');
}

export function parseStatus(porcelain: string): { branch: string | null; ahead: number; behind: number; changes: number } {
	let branch: string | null = null;
	let ahead = 0;
	let behind = 0;
	let changes = 0;
	for (const line of porcelain.split('\n')) {
		if (line.startsWith('# branch.head ')) {
			branch = line.slice(14);
		} else if (line.startsWith('# branch.ab ')) {
			const m = /\+(\d+) -(\d+)/.exec(line);
			if (m) {
				ahead = Number(m[1]);
				behind = Number(m[2]);
			}
		} else if (line && !line.startsWith('#')) {
			changes++;
		}
	}
	return { branch: branch === '(detached)' ? 'detached' : branch, ahead, behind, changes };
}

/**
 * A remote URL as the same repo's URL reads on any machine: `git@github.com:o/r.git`,
 * `https://github.com/o/r` and `ssh://git@github.com:22/o/r.git` are all `github.com/o/r`; a local
 * path (or `file://` URL) stays a path.
 */
export function normalizeRemote(url: string): string {
	const u = url.trim().replace(/\/+$/, '').replace(/\.git$/, '').replace(/\/+$/, '');
	const file = /^file:\/\/(\/.*)$/.exec(u);
	if (file) {
		return file[1];
	}
	const scheme = /^(?:ssh|git|https?|git\+ssh|ssh\+git):\/\/(?:[^@/]*@)?([^/:]+)(?::\d*)?(\/.*)?$/i.exec(u);
	if (scheme) {
		return `${scheme[1].toLowerCase()}${(scheme[2] ?? '').replace(/^\/+/, '/')}`;
	}
	const scp = /^(?:[^@/]+@)?([^/:]+):(?!\/\/)(.+)$/.exec(u);
	if (scp && !u.startsWith('/')) {
		return `${scp[1].toLowerCase()}/${scp[2].replace(/^\/+/, '')}`;
	}
	return u;
}

/** `git config --get-regexp` lines (`remote.<name>.url <url>`) → normalized URLs, sorted, unique. */
export function parseRemotes(out: string): string[] {
	const urls = new Set<string>();
	for (const line of out.split('\n')) {
		const space = line.indexOf(' ');
		if (space > 0 && line.slice(space + 1).trim()) {
			urls.add(normalizeRemote(line.slice(space + 1)));
		}
	}
	return [...urls].sort();
}

/** null: not a repo. Throws when git can't be run there (the caller keeps its last answer). */
export async function readGit(exec: Exec, folder: string, machine: string | null): Promise<GitInfo | null> {
	const where = await exec(['git', 'rev-parse', '--path-format=absolute', '--git-common-dir', '--show-toplevel'], folder, machine, 10);
	if (where.code !== 0) {
		if (/not a git repository/i.test(where.stderr)) {
			return null;
		}
		throw new Error(where.stderr.trim() || 'git failed');
	}
	const [common, top] = where.stdout.trim().split('\n');
	if (!common || !top) {
		return null;
	}
	const status = await exec(['git', 'status', '--porcelain=v2', '--branch'], folder, machine, 15);
	const s = status.code === 0 ? parseStatus(status.stdout) : { branch: null, ahead: 0, behind: 0, changes: 0 };
	// Exit 1: no remote. Any failure leaves the remotes out rather than the whole answer.
	const remotes = await exec(['git', 'config', '--get-regexp', '^remote\\..*\\.url$'], folder, machine, 10)
		.then((r) => r.code === 0 ? parseRemotes(r.stdout) : [], () => []);
	return {
		repoKey: JSON.stringify([machine, common]),
		name: repoName(common),
		top,
		common,
		linked: common !== `${top}/.git`,
		...s,
		remotes,
	};
}

/** Why a typed branch name can't be one, or undefined (git has the last word). */
export function branchProblem(value: string): string | undefined {
	const v = value.trim();
	if (!v) {
		return 'Type a branch name';
	}
	if (/\s/.test(v) || v.startsWith('-') || v.includes('..') || /[~^:?*[\\]|@\{|\/$|\.lock$|^\/|\/\//.test(v)) {
		return 'Not a valid branch name';
	}
	return undefined;
}

/** `<top>.worktrees/<branch>`, the branch's slashes as `-`. */
export const worktreePath = (top: string, branch: string): string => `${top.replace(/\/+$/, '')}.worktrees/${branch.replace(/\//g, '-')}`;
