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
	return {
		repoKey: JSON.stringify([machine, common]),
		name: repoName(common),
		top,
		linked: common !== `${top}/.git`,
		...s,
	};
}
