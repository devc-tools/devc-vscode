# devc Sidebar: devc web's repo cards in a VS Code webview, over herdr-core

Requested by the user on 2026-12-14. A new, self-contained extension at
`extensions/devc-sidebar-vscode/` whose activity-bar view is a **webview** drawing devc web's
sidebar UX (repo cards, agents by urgency, grouping), fed by **herdr-core** (`hc`) on the machine
VS Code runs on. The point over the Herdr app's `devc-sidebar` mod: files open in VS Code editors,
so language features work.

Decided with the user:

- **New extension.** herdr-vscode (Herdr TUI, `remote-api-bridge`, tree views) stays as it is and
  is reference only. Code is copied in with the usual header, never shared at build time:
  `// Ported from <source> at <short sha>; maintained separately.`
- **The UX is devc web's** (`devc-tools/devc/web/static/sidebar.js`, `cards.js`,
  `lib/sidebar.js`), as narrowed by the Herdr app's mod (`herdr-app/mods/devc-sidebar/`), which
  builds the same cards from herdr-core data alone. That mod is the closest model.
- **Host side, no VS Code remote.** The extension runs in the local VS Code window (the Mac). It
  never uses VS Code's Remote-Containers (it would share git credentials). Containers and
  sandboxes are reached through herdr-core machines (`machine.exec`, `file.*`), as the other
  extensions reach them through `docker exec`.
- **A row click opens a VS Code terminal** running `hc attach <address>`, reused while open.

## Phases

1. **Cards** (this plan's checklist): scaffold, the hc client, cards from every terminal of every
   machine, git marks, ranking, grouping, row and card actions.
2. **Files** (a later plan): an `hc-files` FileSystemProvider over `file.read` / `file.write` and
   `machine.exec` (stat, readdir), a card's changed files and Open Folder; a repo on this machine
   opens as `file:` (full language servers). Language servers on a sandbox's files need the files
   on this machine (a devc-sbx `--host` workspace is): map such a path back to its host folder
   where the machine's mounts say so; otherwise only VS Code's single-file features apply.
   *Done without a plan doc (2026-12-16):* the Files view (follows the active card, can be pinned),
   `hc-files` over `machine.exec` + `file.write` (`file.read` refuses non-text), sandbox mounts
   mapped to `file:`, Open Folder for local roots. Still to do: a card's changed files.
3. **Git** (a later plan): a card's Commits / Staged / Changes sections, stage and commit run in
   the machine with `machine.exec`, Fetch / Pull / Push as devc web defines them.
4. **Triage** (a later plan): Not in use (park), repo colors, tags, scope picker, past sessions.

## Existing touchpoints

| Path | Role |
| --- | --- |
| `extensions/herdr-vscode/` | Scaffold source: `esbuild.mjs` (extension + webview bundles), `tsconfig.json`, `src/webview/tsconfig.json`, `.vscode/`, `.vscode-test.mjs`, `.vscodeignore`, `.npmrc`, `.nvmrc`, `eslint.config.mjs`. `src/agentMarks.ts` (agent mark path data). |
| `herdr-app/mods/devc-sidebar/main.js`, `git.js` | Card model: rows from terminals, card per `[machine, git top]`, `rank`, `byUrgency`, `boxes`, `readGit`. |
| `devc-tools/devc/web/static/lib/sidebar.js` | `cardRank`, `repoNeedsGit`, `STATUS_ORDER`. |
| `devc-tools/devc-core/hc.ts` | Reference for herdr-core's wire facts (generation 1, error kinds). Not imported. |
| Root `README.md` | Gains a bullet for the new extension. |

## Contracts

### herdr-core access

- The extension spawns **`hc connect`** (the API over stdin/stdout, plain JSON-RPC 2.0, one
  message per line) instead of resolving the socket path, so the Mac's and Linux's socket
  locations need no code. Two processes: one for calls, one that calls `events.subscribe {}` and
  then carries only `event` notifications.
- First call on each: `hello {generation: 1}`; a `generation` other than 1 is an error shown in
  the view.
- Methods used: `hello`, `terminal.list {}`, `machine.list {}`, `events.subscribe {}`,
  `machine.exec {argv, cwd, on?, timeout}`, `terminal.kill {terminal}`, `terminal.run` (New
  terminal here: `{argv?: [], cwd, on?}`, see below). Nothing else is sent; the webview never
  reaches hc.
- Snapshot: `terminal.list` (live only). Events (`created`, `foreground`, `title`, `labels`,
  `status`, `turn`, `finished`, `removed`) refresh it; `missed`, a restarted `hc connect` or any
  event the client does not model take a fresh `terminal.list`. `machine.list` every 5 s while
  the view is visible.
- Setting `devcSidebar.hcPath` (application scope, default `hc`; when `hc` is not on the
  extension host's `PATH`, `~/.local/bin/hc` is tried).

### Terminal → row → card (pure, no `vscode` import: `src/model.ts`)

- A terminal's **machine** is the part of its address before `/` (`devc-sbx-acme/t7` →
  `devc-sbx-acme`); none means this computer (`null`).
- Its **folder** is `foreground.cwd`, else `cwd`.
- It is an **agent** when `status` is non-null; its state is `status.state` mapped onto
  `blocked | done | working | idle` (anything else → `idle`); its app is `status.app`.
- Its **label**: `name`, else `title` (status glyphs stripped as the mod's `clean`), else
  `foreground.name`, else the address.
- **Git per `[machine, folder]`**: `git rev-parse --path-format=absolute --git-common-dir
  --show-toplevel` then `git status --porcelain=v2 --branch`, both by `machine.exec` with `on`
  set to the machine (omitted for this computer) and `timeout` 10 / 15 s. Result
  `{repoKey, name, top, linked, branch, ahead, behind, changes}` or `null` (not a repo), as the
  mod's `readGit`. A folder is read when first seen, then at most every 20 s while the view is
  visible, six at a time; a failure keeps the last answer.
- **Card** per `[machine, git.top]`; rows outside any repo share one **Other terminals** card
  per machine. Card name: `basename(top)`; subtitle: the repo name when it differs (a worktree),
  the branch, and the machine when the grouping mixes machines.
- **Rank** as devc web's `cardRank` without tiles: the most urgent agent's index in
  `STATUS_ORDER = [blocked, done, working, idle]`; with no agent, 4 when `changes > 0 ||
  ahead > 0`, else 5. Ties: the latest `status_ms` among its agents, else the latest
  `created_ms`, newest first.
- Rows in a card: agents by status order then latest `status_ms`, then other terminals by
  `created_ms`.
- **Grouping** (`devcSidebar.group` in the view's state, default `machine`): `none` (one list),
  `machine` (a box per machine, this computer last), `repo` (a box per `repoKey`, Other terminals
  boxed per machine). Boxes ordered by their first card.

### Extension ↔ webview messages (`src/protocol.ts`, imported by both bundles)

Extension → webview:

```ts
type ToView =
  | { type: 'state'; state: ViewState }
  | { type: 'error'; message: string | null };   // null clears

interface ViewState {
  group: 'none' | 'machine' | 'repo';
  folded: string[];            // box keys folded
  boxes: Box[];
}
interface Box { key: string; name: string | null; kind: 'all' | 'machine' | 'host' | 'repo' | 'other'; cards: Card[] }
interface Card {
  key: string;                 // JSON [machine, top]
  machine: string | null;
  name: string;
  sub: string;                 // "repo · branch · machine", parts left out when empty
  folder: string | null;       // git top, or null for Other terminals
  git: { branch: string | null; ahead: number; behind: number; changes: number } | null;
  top: { status: AgentState; count: number } | null;
  rows: Row[];
}
interface Row {
  address: string;
  label: string;
  agent: { app: string | null; state: AgentState; since: number | null; msg: string | null } | null;
  program: string | null;      // foreground.name
}
type AgentState = 'blocked' | 'done' | 'working' | 'idle';
```

Webview → extension:

```ts
type FromView =
  | { type: 'ready' }
  | { type: 'openRow'; address: string }                 // hc attach in a VS Code terminal
  | { type: 'openCard'; key: string }                    // its most urgent row
  | { type: 'endRow'; address: string }                  // asks, then terminal.kill
  | { type: 'newTerminal'; key: string }                 // a shell in the card's folder on its machine
  | { type: 'setGroup'; group: 'none' | 'machine' | 'repo' }
  | { type: 'toggleBox'; key: string };
```

### VS Code surface

- View container `devcSidebar` in the activity bar, one webview view `devcSidebar.cards`
  (**Repos**). Commands: `devcSidebar.refresh` (view title), `devcSidebar.group.none`,
  `.machine`, `.repo` (also the view's own header buttons).
- **openRow**: a terminal named `<label> · <machine or "this computer">`, `shellPath` the hc
  path, `shellArgs: ['attach', address]`; the same address focuses its open terminal instead.
- **newTerminal**: `terminal.run {cwd: folder, on: machine?}` with the default shell (no argv),
  then openRow on the returned address.
- **endRow**: modal `End <label>?` / `Ends this terminal's program.`; yes → `terminal.kill`.
- The webview's CSP allows only its own script and style (`webview.cspSource`, a nonce); colors
  come from VS Code theme variables; agent marks from `agentMarks.ts`' paths as inline SVG.

## Concept boundaries

- **Card** here is a repo checkout on a machine, as in devc web; not a herdr-vscode tree item.
- **Machine** is herdr-core's (`machine.list`); not devc-vscode's "environment" nor herdr-vscode's
  "session".
- No spaces, tabs or panes: those are the Herdr app's and the Herdr TUI's. A terminal's
  `herdr.space` / `where` labels are ignored.
- **Attach** is `hc attach` in a VS Code terminal, not herdr-vscode's tiles webview.

## .gitignore

Covered by the root's `out`, `dist`, `node_modules`, `.vscode-test/`, `*.vsix`.

## Checklist

- [x] 1. Scaffold `extensions/devc-sidebar-vscode/` from herdr-vscode (esbuild: `dist/extension.js` and `dist/webview/sidebar.js`): manifest, configs, `.vscode/`, LICENSE, README, CHANGELOG
- [x] 2. `src/hc.ts`: `hc connect` client (calls, subscription, restart with backoff, hello check)
- [x] 3. `src/model.ts` + tests: rows, cards, rank, ordering, boxes
- [x] 4. `src/git.ts` + tests: `readGit` over `machine.exec`, porcelain v2 parsing
- [x] 5. `src/protocol.ts`, `src/sidebarView.ts`: the webview view, state pushes, message handling
- [x] 6. `src/webview/sidebar.ts`, `sidebar.css`: header (grouping toggle), boxes, cards, rows, agent marks, hover × and card ⊕
- [x] 7. `src/terminals.ts`: attach terminals reused by address, New terminal here, End
- [x] 8. Root `README.md` bullet, `.plans/PLAN.md` entry
- [ ] 9. Validation

## Validation

- [x] `npm run build`, `npm run lint` clean; unit suites (`model`, `git`) pass with mocha outside VS Code.
- [x] Against this sandbox's live `hc` (no VS Code): a script drives `src/hc.ts` + `src/model.ts` and prints the cards for the running terminals.
- [ ] In VS Code on the Mac: the Repos view shows cards for host and `devc-sbx-*` terminals, agent marks change with status, a row click attaches, the grouping toggle and folds stick across reloads, New terminal here opens on the right machine, End asks first.

## Outcome (phase 1 so far)

Built 2026-12-14: the extension, `hc connect` client, model, git reads, webview, attach terminals.
`npm run build`, `npm run lint` clean; `npm run unit` 12 passing; `vsce package` succeeds. Live in
the code-sbx sandbox (local core only, no machines added): a script driving `Store` printed the
expected cards for the running terminals in both groupings, `terminal.run` with no argv opened a
shell (`/bin/bash`) and `terminal.kill` removed it from the store. Not run: anything in VS Code
(no VS Code here), and machine terminals (`machine/tN`) and `terminal.run {on}` (no machine is
added in this sandbox; `newTerminal` handles both a bare and a `machine/` address).
