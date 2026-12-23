// A folder's past Claude sessions, for a card's history drawer: the newest that started in the
// folder or below it, read from the machine's Claude home with one `machine.exec`. A trimmed port
// of devc web's `devc/web/sessions.ts` (Claude only; maintained separately). Pure, no `vscode`.
//
// Everything read here is the machine's, so it is untrusted: the session id must be a uuid (it
// goes on the resume command line), `cwd` an absolute path (it becomes a new shell's folder), and
// titles are only ever shown. The script never prints a whole session line (one can be
// megabytes), only `grep -o` matches of `"key":"<JSON string>"`, decoded here.

/** How many sessions a drawer lists. */
export const MAX_SESSIONS = 20;
/** How many session files are read for them: folders sharing a prefix (worktrees) are dropped after. */
const CANDIDATES = 100;
/** A title's longest, as devc's `taskTitle`. */
const MAX_TITLE = 80;
export const UNTITLED = '(untitled)';

/** One listed session. */
export interface AgentSession {
	/** Claude's session id: a uuid. */
	id: string;
	/** Its custom title, else Claude's own, else the last prompt: one line, at most 80 characters. */
	title: string;
	/** The folder it started in, where it has to be resumed. */
	cwd: string;
	/** Last activity, epoch ms: its last `timestamp`, else the file's mtime. */
	updated: number;
	/** The herdr-core terminal id (`t3`, on its machine's core) a live Claude process has it open in. */
	terminal: string | null;
}

/** Whether `v` is a session id as `claude --resume` takes one: a uuid. */
export function isSessionId(v: string): boolean {
	return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
}

/** Claude's session folder name for a start folder: every non-alphanumeric made `-`. */
export function claudeDirPrefix(folder: string): string {
	return folder.replace(/[^A-Za-z0-9]/g, '-');
}

/**
 * Per live Claude process, `R <session id> <HC_TERMINAL_ID>`, from Claude Code's per-process
 * records (`$CLAUDE_CONFIG_DIR/sessions/<pid>.json`, its own state, not a documented interface).
 * A record counts only when its pid is live and that process's start time (`/proc/<pid>/stat`
 * field 22) is the record's `procStart`. macOS, with no `/proc`: `M <session id> <ps -E line>`,
 * the start time as Claude writes it there (`ps -o lstart=` in UTC). No `${…}`: a template literal.
 */
const RUNNING_PROBE = String.raw`d=$CLAUDE_CONFIG_DIR; [ -n "$d" ] || d=$HOME/.claude
if [ "$(uname -s)" = Darwin ]; then
for f in "$d"/sessions/*.json; do
  [ -f "$f" ] || continue
  pid=$(basename "$f" .json)
  case $pid in ''|*[!0-9]*) continue ;; esac
  kill -0 "$pid" 2>/dev/null || continue
  st=$(LC_ALL=C TZ=UTC ps -o lstart= -p "$pid" 2>/dev/null | sed 's/^ *//; s/ *$//')
  [ -n "$st" ] || continue
  grep -qF "\"procStart\":\"$st\"" "$f" || continue
  id=$(grep -oE '"sessionId":"[0-9A-Fa-f-]+"' "$f" | head -n1 | cut -d'"' -f4)
  cmd=$(ps -E -ww -o command= -p "$pid" 2>/dev/null | head -n1)
  [ -n "$id" ] && [ -n "$cmd" ] && printf 'M %s %s\n' "$id" "$cmd"
done
else
for f in "$d"/sessions/*.json; do
  [ -f "$f" ] || continue
  pid=$(basename "$f" .json)
  case $pid in ''|*[!0-9]*) continue ;; esac
  [ -r "/proc/$pid/environ" ] || continue
  st=$(sed 's/^.*) //' "/proc/$pid/stat" 2>/dev/null | awk '{print $20}')
  [ -n "$st" ] || continue
  grep -q "\"procStart\":\"$st\"" "$f" || continue
  id=$(grep -oE '"sessionId":"[0-9A-Fa-f-]+"' "$f" | head -n1 | cut -d'"' -f4)
  t=$(tr '\000' '\n' < "/proc/$pid/environ" | sed -n 's/^HC_TERMINAL_ID=//p' | head -n1)
  [ -n "$id" ] && [ -n "$t" ] && printf 'R %s %s\n' "$id" "$t"
done
fi
true
`;

/**
 * `sh -c SESSIONS_SCRIPT sh <prefix>`: the newest session files in Claude's folders for the start
 * folder (`<prefix>`) and its subfolders (`<prefix>-*`, which also catches sibling folders sharing
 * the prefix; dropped by cwd after), newest first (`mt` prints `<mtime> <path>`: GNU and BusyBox
 * `stat -c`, else macOS's `stat -f`, picked once). Per file `S <mtime> <path>`, then tagged
 * `grep -o` matches: `C` (first cwd), `T` (last of each title key), `L` (last `timestamp` in its
 * last 256 KiB). Then {@link RUNNING_PROBE}'s lines. No `${…}`: a template literal.
 */
export const SESSIONS_SCRIPT = String.raw`p=$1
if stat -c %Y / >/dev/null 2>&1; then mt() { stat -c '%Y %n' "$@"; }; else mt() { stat -f '%m %N' "$@"; }; fi
S='"(\\.|[^"\\])*"'
c=$CLAUDE_CONFIG_DIR; [ -n "$c" ] || c=$HOME/.claude; c=$c/projects
mt "$c/$p"/*.jsonl "$c/$p"-*/*.jsonl 2>/dev/null | sort -rn | head -n ` + String(CANDIDATES) + String.raw` | while read -r m f; do
  printf 'S %s %s\n' "$m" "$f"
  grep -m1 -oE "\"cwd\":$S" "$f" | head -n1 | sed 's/^/C /'
  grep -oE "\"(customTitle|aiTitle|lastPrompt)\":$S" "$f" |
    awk -F'"' '{l[$2]=$0} END{for(k in l) print "T " l[k]}'
  tail -c 262144 "$f" | grep -oE '"timestamp":"[0-9]{4}-[0-9]{2}-[0-9]{2}T[^"]*"' | tail -n1 | sed 's/^/L /'
done
` + RUNNING_PROBE;

/** The argv that lists `folder`'s sessions on its machine. */
export function sessionsArgv(folder: string): string[] {
	return ['sh', '-c', SESSIONS_SCRIPT, 'sh', claudeDirPrefix(folder.replace(/\/+$/, ''))];
}

/** `"key":"…"` (a `grep -o` match) as `[key, value]`, or null. */
function jsonPair(match: string): [string, string] | null {
	try {
		const [entry] = Object.entries(JSON.parse(`{${match}}`) as Record<string, unknown>);
		return entry && typeof entry[1] === 'string' ? [entry[0], entry[1]] : null;
	} catch {
		return null;
	}
}

/** Its first non-empty line, at most {@link MAX_TITLE} characters. */
export function sessionTitle(text: string): string {
	const line = text.split('\n').map((l) => l.trim()).find((l) => l !== '') ?? '';
	return line.length > MAX_TITLE ? `${line.slice(0, MAX_TITLE - 1)}…` : line;
}

/** The last `NAME=…` token of a `ps -E` line (the environment follows the command), or null. */
function envToken(line: string, name: string): string | null {
	let value: string | null = null;
	for (const token of line.split(/\s+/)) {
		if (token.startsWith(`${name}=`)) {
			value = token.slice(name.length + 1);
		}
	}
	return value || null;
}

/** Whether `path` is `folder` or inside it. */
function within(path: string, folder: string): boolean {
	const f = folder.replace(/\/+$/, '');
	return path === f || path.startsWith(`${f}/`);
}

/**
 * {@link SESSIONS_SCRIPT}'s output as `folder`'s sessions: those that started in it or below,
 * newest first, at most `max`, each with the terminal a live Claude process has it open in.
 * Drops anything malformed; never throws.
 */
export function parseSessions(out: string, folder: string, max = MAX_SESSIONS): AgentSession[] {
	const running = new Map<string, string>();
	const blocks: { mtime: number; path: string; lines: [string, string][] }[] = [];
	for (const line of out.split('\n')) {
		const sp = line.indexOf(' ');
		if (sp < 0) {
			continue;
		}
		const tag = line.slice(0, sp);
		const rest = line.slice(sp + 1);
		if (tag === 'R' || tag === 'M') {
			const m = tag === 'R' ? /^(\S+) (\S+)$/.exec(rest) : /^(\S+) (.*)$/.exec(rest);
			const terminal = m ? (tag === 'R' ? m[2] : envToken(m[2], 'HC_TERMINAL_ID')) : null;
			if (m && isSessionId(m[1]) && terminal && /^[\w.-]+$/.test(terminal) && !running.has(m[1])) {
				running.set(m[1], terminal);
			}
		} else if (tag === 'S') {
			const m = /^(\d+) (\/.*)$/.exec(rest);
			// A malformed head: its lines are dropped with it.
			blocks.push(m ? { mtime: Number(m[1]), path: m[2], lines: [] } : { mtime: NaN, path: '', lines: [] });
		} else {
			blocks.at(-1)?.lines.push([tag, rest]);
		}
	}
	const out2: AgentSession[] = [];
	const seen = new Set<string>();
	for (const b of blocks) {
		if (!Number.isFinite(b.mtime) || !b.path) {
			continue;
		}
		const pairs = (tag: string) => b.lines.filter(([t]) => t === tag).map(([, v]) => jsonPair(v)).filter((p): p is [string, string] => p !== null);
		const id = b.path.slice(b.path.lastIndexOf('/') + 1).replace(/\.jsonl$/, '');
		const cwd = pairs('C').find(([k]) => k === 'cwd')?.[1] ?? '';
		if (!isSessionId(id) || seen.has(id) || !cwd.startsWith('/') || /[\n\0]/.test(cwd) || !within(cwd, folder)) {
			continue;
		}
		seen.add(id);
		const titles = new Map(pairs('T'));
		const title = [titles.get('customTitle'), titles.get('aiTitle'), titles.get('lastPrompt')]
			.map((t) => sessionTitle(t ?? '')).find((t) => t !== '') ?? '';
		// Claude appends untimed lines to old sessions, touching the file: its last timestamp is when it was last at work.
		const last = Date.parse(pairs('L').at(-1)?.[1] ?? '');
		out2.push({ id, title: title || UNTITLED, cwd, updated: Number.isFinite(last) ? last : b.mtime * 1000, terminal: running.get(id) ?? null });
	}
	return out2.sort((a, b) => b.updated - a.updated || a.id.localeCompare(b.id)).slice(0, max);
}

/** The command typed into a new shell to resume session `id` (a uuid, checked). */
export function resumeLine(id: string): string {
	if (!isSessionId(id)) {
		throw new Error(`not a session id: ${id}`);
	}
	return `exec claude --resume ${id}`;
}
