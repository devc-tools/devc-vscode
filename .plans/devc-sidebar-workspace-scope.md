# devc Sidebar: This workspace scope

Requested by the user on 2026-12-16. The Repos view (`extensions/devc-sidebar-vscode/`) shows
every live herdr-core terminal of every machine. A toggle narrows it to the cards related to this
VS Code window's workspace folders, on this computer and on any machine (sandbox, container, SSH).
The workspace's repos also show as cards when no terminal is open in them.

## Contracts

### Scope

- `ViewState.scope: 'all' | 'workspace'`, kept in the window's `workspaceState` under
  `devcSidebar.scope` (default `all`). Webview → extension: `{ type: 'setScope'; scope }`.
- Commands `devcSidebar.scope.all` ("Show Every Repo"), `devcSidebar.scope.workspace` ("Show This
  Workspace's Repos"), category `devc Sidebar`.
- Header: a toggle button (folder icon, `aria-pressed`) left of the grouping picker; title reads
  `In use` (all) or `This workspace` (workspace).
- Workspace scope with no `file:` workspace folder: the empty text is `No folder open in this
  window.`; with folders but no matching cards: `No repos or terminals in this workspace's folders.`

### Workspace folders

- `vscode.workspace.workspaceFolders` with scheme `file`, re-read on
  `onDidChangeWorkspaceFolders`. Each is read with `readGit` on this computer (machine `null`),
  like a terminal's folder (first seen, then at most every 20 s while visible), whatever the scope.
- **Workspace cards**: each workspace folder in a repo whose `[null, top]` card has no terminal gets
  an empty card (no rows), in both scopes. A click on an empty card's head runs New terminal
  there (`newTerminal`) instead of `openCard`.

### Git additions (`src/git.ts`)

- `GitInfo` gains `common: string` (absolute common git dir) and `remotes: string[]` (normalized,
  sorted, unique).
- Remotes: `git config --get-regexp ^remote\..*\.url$` (cwd the folder, same machine, timeout
  10 s); each line is `remote.<name>.url <url>`; exit code 1 (none) → `[]`; any other failure → `[]`.
- Normalize (`normalizeRemote`): trim, strip trailing `/` and `.git`; `scheme://[user@]host[:port]/path`
  → `host/path` (host lowercased, port dropped) for `ssh`, `git`, `http`, `https`; scp form
  `[user@]host:path` (no `/` before the `:`) → `host/path`; `file:///p` → `/p`; an absolute path
  stays as is. So `git@github.com:o/r.git`, `https://github.com/o/r` and
  `ssh://git@github.com:22/o/r.git` are all `github.com/o/r`.

### Related to the workspace (`src/model.ts`, pure)

A card is related when any holds, against the workspace folders' paths `W` and their `GitInfo`s `G`:

1. `card.machine === null` and `card.folder` equals, is inside, or contains a path in `W`.
2. `card.git.repoKey` equals a `G` entry's (`[null, common]`: local worktrees of a workspace repo).
3. `card.git.remotes` shares a URL with any `G` entry's `remotes`.
4. A `card.git.remotes` entry (a path) equals a `G` entry's `top` or `common`.

Other terminals cards (no git) keep, on this computer only, the rows whose folder is inside a path
in `W`; a card left with no rows is dropped. Boxes and ranking are unchanged.

## Checklist

- [x] 1. `src/git.ts`: `common`, `remotes`, `normalizeRemote`; tests
- [x] 2. `src/model.ts`: workspace cards in `buildCards`, `relatedToWorkspace` filter; tests
- [x] 3. `src/store.ts`: workspace folders read alongside terminal folders
- [x] 4. `src/protocol.ts`, `src/sidebarView.ts`, `src/extension.ts`, `package.json`: scope state, message, commands, folder tracking, empty-card click
- [x] 5. `src/webview/sidebar.ts`, `sidebar.css`: header toggle, empty texts, empty cards
- [x] 6. README, CHANGELOG

## Validation

- [x] `npm run build`, `npm run lint` clean; `npm run unit` passes (new git and model tests included).
- [ ] In VS Code on the Mac: the toggle narrows the view to this window's repos, including a sandbox checkout of the same GitHub repo; a workspace repo with no terminal shows a card whose click opens a shell; the scope is kept per window across reloads.

## Relevant Files

- `extensions/devc-sidebar-vscode/src/git.ts`
- `extensions/devc-sidebar-vscode/src/model.ts`
- `extensions/devc-sidebar-vscode/src/store.ts`
- `extensions/devc-sidebar-vscode/src/protocol.ts`
- `extensions/devc-sidebar-vscode/src/sidebarView.ts`
- `extensions/devc-sidebar-vscode/src/extension.ts`
- `extensions/devc-sidebar-vscode/src/webview/sidebar.ts`
- `extensions/devc-sidebar-vscode/src/webview/sidebar.css`
- `extensions/devc-sidebar-vscode/src/test/git.test.ts`
- `extensions/devc-sidebar-vscode/src/test/model.test.ts`
- `extensions/devc-sidebar-vscode/package.json`
- `extensions/devc-sidebar-vscode/README.md`
- `extensions/devc-sidebar-vscode/CHANGELOG.md`
- `.plans/PLAN.md`

## Outcome

Built 2026-12-16. `npm run build`, `npm run lint` clean; `npm run unit` 14 passing. Live on the
Mac against `hc` (a script driving `Store`, no VS Code): with this repo as the workspace folder only
its card remained of three; adding a folder with no terminal (`herdr-plugins`) gave an empty card
with its remote read. Not run: the VS Code check, and a sandbox / container checkout (no machine
terminals were running).
