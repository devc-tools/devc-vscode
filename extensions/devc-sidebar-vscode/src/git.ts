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
/**
 * A folder's git: first who it is (repo, top, branch, remotes: all a card's box and label need),
 * given to `identified` as soon as known with no counts yet; then `git status` for the counts,
 * which in a big repo can take seconds.
 */
export async function readGit(exec: Exec, folder: string, machine: string | null, identified?: (g: GitInfo) => void): Promise<GitInfo | null> {
	const [where, remotes] = await Promise.all([
		exec(['git', 'rev-parse', '--path-format=absolute', '--git-common-dir', '--show-toplevel', '--abbrev-ref', 'HEAD'], folder, machine, 10),
		// Exit 1: no remote. Any failure leaves the remotes out rather than the whole answer.
		exec(['git', 'config', '--get-regexp', '^remote\\..*\\.url$'], folder, machine, 10)
			.then((r) => r.code === 0 ? parseRemotes(r.stdout) : [], () => []),
	]);
	if (where.code !== 0) {
		if (/not a git repository/i.test(where.stderr)) {
			return null;
		}
		// No commits yet: --abbrev-ref HEAD fails, the rest printed.
		if (!/ambiguous argument 'HEAD'|unknown revision/i.test(where.stderr)) {
			throw new Error(where.stderr.trim() || 'git failed');
		}
	}
	const [common, top, head] = where.stdout.trim().split('\n');
	if (!common || !top) {
		return null;
	}
	const identity: GitInfo = {
		repoKey: JSON.stringify([machine, common]),
		name: repoName(common),
		top,
		common,
		linked: common !== `${top}/.git`,
		// As parseStatus says it: `detached` off a branch; none yet with no commits (status names it).
		branch: !head || where.code !== 0 ? null : head === 'HEAD' ? 'detached' : head,
		ahead: 0,
		behind: 0,
		changes: 0,
		remotes,
	};
	identified?.(identity);
	const status = await exec(['git', 'status', '--porcelain=v2', '--branch'], folder, machine, 15);
	return status.code === 0 ? { ...identity, ...parseStatus(status.stdout) } : identity;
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

/** New Worktree's source: a local branch, a remote one, or the checkout's commit (when on none). */
export interface WorktreeSource {
	/** What `git worktree add` starts from: `x`, `origin/x` or `HEAD`. */
	ref: string;
	kind: 'local' | 'remote' | 'commit';
	/** The local branch it suggests: `x` for `x` and `origin/x`; '' for a commit. */
	local: string;
	oid: string;
	subject: string;
}

/** Lists refs/heads and refs/remotes, newest commit first, as parseSources reads them. */
export const SOURCE_REFS_ARGV = ['git', 'for-each-ref', '--sort=-committerdate', '--format=%(refname)%00%(objectname:short)%00%(subject)', 'refs/heads', 'refs/remotes'];

/** SOURCE_REFS_ARGV's output: local branches, then remote ones (a remote's HEAD left out). */
export function parseSources(refs: string): WorktreeSource[] {
	const local: WorktreeSource[] = [];
	const remote: WorktreeSource[] = [];
	for (const line of refs.split('\n')) {
		const [ref, oid = '', subject = ''] = line.split('\0');
		if (ref.startsWith('refs/heads/')) {
			const name = ref.slice(11);
			local.push({ ref: name, kind: 'local', local: name, oid, subject });
		} else if (ref.startsWith('refs/remotes/')) {
			const full = ref.slice(13);
			const slash = full.indexOf('/');
			const name = slash > 0 ? full.slice(slash + 1) : '';
			if (name && name !== 'HEAD') {
				remote.push({ ref: full, kind: 'remote', local: name, oid, subject });
			}
		}
	}
	return [...local, ...remote];
}

/** `git worktree list --porcelain`: each branch a worktree is on, with its folder (git won't add another). */
export function parseWorktreeList(list: string): Map<string, string> {
	const out = new Map<string, string>();
	let folder = '';
	for (const line of list.split('\n')) {
		if (line.startsWith('worktree ')) {
			folder = line.slice(9);
		} else if (line.startsWith('branch refs/heads/')) {
			out.set(line.slice(18), folder);
		}
	}
	return out;
}

/**
 * Where a repo's new worktrees go, from its common git dir: `<main>.worktrees` beside a main
 * checkout (`/w/app/.git`), the folder holding a hidden bare repo (`/w/proj/.bare`: `/w/proj`,
 * with its worktrees), else `<repo>.worktrees` beside a bare one (`/srv/app.git`: `/srv/app.worktrees`).
 */
export function worktreeHome(common: string): string {
	const dir = common.replace(/\/+$/, '');
	const slash = dir.lastIndexOf('/');
	const parent = dir.slice(0, slash) || '/';
	const base = dir.slice(slash + 1);
	if (base === '.git') {
		return `${parent}.worktrees`;
	}
	if (base.startsWith('.')) {
		return parent;
	}
	return `${parent === '/' ? '' : parent}/${base.replace(/\.git$/, '')}.worktrees`;
}

/** The folder name New Worktree suggests for a branch: its slashes as `-`. */
export const worktreeFolderName = (branch: string): string => branch.replace(/\//g, '-');

/** Why a typed worktree folder name can't be one, or undefined. */
export function folderProblem(value: string): string | undefined {
	const v = value.trim();
	if (!v) {
		return 'Type a folder name';
	}
	if (v.includes('/') || v === '.' || v === '..' || v.startsWith('-')) {
		return 'One folder name, no / and not starting with -';
	}
	return undefined;
}

/**
 * Why `branch` can't be the new worktree's branch from `source`, or undefined: it is already on a
 * worktree (`worktrees`: branch → folder), or it is an existing local branch other than the source
 * (it would have to be moved to the source to be one).
 */
export function targetProblem(branch: string, source: WorktreeSource, sources: readonly WorktreeSource[], worktrees: ReadonlyMap<string, string>): string | undefined {
	const at = worktrees.get(branch);
	if (at !== undefined) {
		return `${branch} is already on the worktree at ${at}`;
	}
	const local = sources.find((s) => s.kind === 'local' && s.ref === branch);
	if (local && !(source.kind === 'local' && source.ref === branch)) {
		return `${branch} exists (${local.oid}): pick it as the source to use it`;
	}
	return branchProblem(branch);
}

/**
 * `git worktree add` for `branch` from `source`: an existing local branch as is; a remote one's
 * name as a new branch tracking it; any other name a new branch from the source, tracking nothing.
 */
export function worktreeAddArgv(path: string, branch: string, source: WorktreeSource): string[] {
	if (source.kind === 'local' && source.ref === branch) {
		return ['git', 'worktree', 'add', '--', path, branch];
	}
	const track = source.kind === 'remote' && source.local === branch ? '--track' : '--no-track';
	return ['git', 'worktree', 'add', track, '-b', branch, '--', path, source.ref];
}


/** A changed file, from `git status --porcelain=v1 -z`: paths relative to the repo's top. */
export interface Changed {
	path: string;
	/** Not in HEAD (untracked or newly added): nothing on the left of its diff. */
	added: boolean;
	/** Gone from the working tree: nothing on the right. */
	deleted: boolean;
	/** A rename's or copy's old path, in HEAD. */
	from?: string;
}

/** `git status --porcelain=v1 -z` (untracked files listed): each entry `XY path`, a rename's old path after it. */
export function parseChanged(z: string): Changed[] {
	const out: Changed[] = [];
	const parts = z.split('\0');
	for (let i = 0; i < parts.length; i++) {
		const e = parts[i];
		if (e.length < 4) {
			continue;
		}
		const xy = e.slice(0, 2);
		const path = e.slice(3);
		const moved = xy.includes('R') || xy.includes('C');
		const from = moved ? parts[++i] : undefined;
		out.push({ path, added: xy === '??' || xy[0] === 'A', deleted: xy.includes('D'), ...(from ? { from } : {}) });
	}
	return out;
}

/**
 * Every folder's `git status` in one `machine.exec` (Not in use): `sh -c IDLE_STATUS_SCRIPT sh <folder>...`.
 * Each folder's status follows a line of `\x1e<folder>`; a folder git can't read has none.
 */
export const IDLE_STATUS_SCRIPT = `for d; do printf '\\036%s\\n' "$d"; git -C "$d" status --porcelain=v2 --branch 2>/dev/null; done; exit 0`;

export type Counts = { ahead: number; behind: number; changes: number };

/** IDLE_STATUS_SCRIPT's output: folder → its counts (a folder with no status left out). */
export function parseStatuses(out: string): Map<string, Counts> {
	const map = new Map<string, Counts>();
	for (const chunk of out.split('\x1e').slice(1)) {
		const nl = chunk.indexOf('\n');
		const folder = nl < 0 ? chunk : chunk.slice(0, nl);
		const body = nl < 0 ? '' : chunk.slice(nl + 1);
		if (folder && body.includes('# branch.')) {
			const { ahead, behind, changes } = parseStatus(body);
			map.set(folder, { ahead, behind, changes });
		}
	}
	return map;
}

/** A file in `git status --porcelain=v2`: its index (x) and work tree (y) states, '.' for none. */
export interface StatusEntry {
	kind: 'changed' | 'conflict' | 'untracked';
	x: string;
	y: string;
	/** Relative to the top. */
	path: string;
	/** A rename's or copy's old path. */
	from?: string;
}

export interface RepoStatus {
	/** HEAD's commit; null before the first commit. */
	oid: string | null;
	/** null when detached. */
	branch: string | null;
	upstream: string | null;
	ahead: number;
	behind: number;
	entries: StatusEntry[];
	/** A merge or rebase stopped for conflicts (or to edit). */
	state: 'merge' | 'rebase' | null;
	/** MERGE_MSG, '#' lines and trailing blank lines dropped: the merge commit's message. */
	mergeMessage: string;
}

/**
 * A repo's state in one `machine.exec`: `sh -c REPO_STATUS_SCRIPT` in its top. Output:
 * `git status --porcelain=v2 -z --branch --untracked-files=all`, `\x1e`, merge|rebase|'', `\x1e`, MERGE_MSG.
 */
export const REPO_STATUS_SCRIPT = [
	'git status --porcelain=v2 -z --branch --untracked-files=all || exit 1',
	'g=$(git rev-parse --git-dir)',
	"printf '\\036'",
	'if [ -d "$g/rebase-merge" ] || [ -d "$g/rebase-apply" ]; then printf rebase; elif [ -f "$g/MERGE_HEAD" ]; then printf merge; fi',
	"printf '\\036'",
	'[ -f "$g/MERGE_MSG" ] && cat "$g/MERGE_MSG"',
	'exit 0',
].join('\n');

/** The `n`th space from the start: a v2 entry's path follows a fixed number of fields. */
function afterFields(line: string, n: number): string {
	let at = -1;
	for (let i = 0; i < n; i++) {
		at = line.indexOf(' ', at + 1);
		if (at < 0) {
			return '';
		}
	}
	return line.slice(at + 1);
}

export function parseRepoStatus(out: string): RepoStatus {
	const [z = '', state = '', msg = ''] = out.split('\x1e');
	const s: RepoStatus = { oid: null, branch: null, upstream: null, ahead: 0, behind: 0, entries: [], state: state === 'merge' || state === 'rebase' ? state : null, mergeMessage: '' };
	const parts = z.split('\0');
	for (let i = 0; i < parts.length; i++) {
		const e = parts[i];
		if (e.startsWith('# ')) {
			const [key, ...rest] = e.slice(2).split(' ');
			const v = rest.join(' ');
			if (key === 'branch.oid') {
				s.oid = v === '(initial)' ? null : v;
			} else if (key === 'branch.head') {
				s.branch = v === '(detached)' ? null : v;
			} else if (key === 'branch.upstream') {
				s.upstream = v;
			} else if (key === 'branch.ab') {
				const m = /^\+(\d+) -(\d+)$/.exec(v);
				if (m) {
					s.ahead = Number(m[1]);
					s.behind = Number(m[2]);
				}
			}
		} else if (e.startsWith('1 ')) {
			s.entries.push({ kind: 'changed', x: e[2], y: e[3], path: afterFields(e, 8) });
		} else if (e.startsWith('2 ')) {
			s.entries.push({ kind: 'changed', x: e[2], y: e[3], path: afterFields(e, 9), from: parts[++i] });
		} else if (e.startsWith('u ')) {
			s.entries.push({ kind: 'conflict', x: e[2], y: e[3], path: afterFields(e, 10) });
		} else if (e.startsWith('? ')) {
			s.entries.push({ kind: 'untracked', x: '?', y: '?', path: e.slice(2) });
		}
	}
	s.mergeMessage = msg.split('\n').filter((l) => !l.startsWith('#')).join('\n').trim();
	return s;
}
