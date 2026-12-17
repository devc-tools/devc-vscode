# devc Sidebar

devc web's repo cards in a VS Code sidebar. The **Repos** view (the **devc** activity-bar icon)
shows every live [herdr-core](https://herdr.dev) terminal on this computer and on every machine
its `hc` has added (devc-sbx sandboxes, devc containers, SSH hosts), as a card per repo checkout.

- **A card** is a repo or worktree folder on one machine: its name, the repo it belongs to (for a
  worktree), its branch, its machine (when the grouping mixes machines), and the git mark as devc
  web draws it: **● N** changes to commit, **↑N** to push, **↓N** to pull. Terminals outside any
  repo get a **folder card** per working folder and machine (dashed, with the folder's parent
  where a repo card shows its branch); By repo boxes them as **Folders**, per machine. A
  terminal's folder is its foreground program's, so a card's terminals move with `cd`.
- **Rows** are the card's terminals: agents first, most urgent first (Needs you, Done, Working,
  Idle) with how long they have been in that state, then shells. The mark is the agent's own
  (Claude Code, Copilot, pi, OpenCode), colored by its state.
- **Cards are ranked** as devc web ranks them: the most urgent agent first, then cards with work
  to commit or push, then the rest; the card that changed last first within a rank.
- **Group** with the header's toggle: List (every card together), By machine (This computer
  pinned to the bottom of the view, only as tall as its cards and at most half the view; the
  machines above scroll on their own), By repo (each repo with its worktrees). Click a box's heading to fold it. Both are
  remembered.
- **This workspace** (the header's folder toggle) keeps only the cards related to this window's
  workspace folders: on this computer, the folders' repos, their worktrees and terminals inside
  them; on any machine, a checkout whose git remote matches a workspace repo's
  (`git@github.com:o/r.git` and `https://github.com/o/r` are the same remote). A folder that is
  a devc-sbx sandbox's home, inside it or around it (as `devc-sbx ls --json` lists the homes)
  brings every card on that sandbox's machine (`devc-sbx-<name>`); a single repo under the home's
  `mount/` does not, and matches by remote as above. Kept per window.
- **Workspace repos with no terminal** show as an empty card; click it for a new shell there.

Click a row to attach to its terminal in an editor tab (`devcSidebar.terminalLocation`: `panel`
for the terminal panel) (`hc attach`; ctrl+\ detaches,
and closing the VS Code terminal leaves the herdr-core terminal running). Click a card's heading
for its most urgent row. Hover a card for **+** (a new shell in its folder, on its machine), a row
for a trash can (end it, after asking: its program stops, unlike closing the VS Code terminal).

**New worktree** (hover a repo's main checkout, not a worktree): type a branch, and
`git worktree add` runs on the card's machine into `<checkout>.worktrees/<branch>` (a `/` in the
branch becomes `-`), on that branch if it exists, else a new one from the checkout's HEAD. A shell
opens there, so its card shows.

**Split** (right-click inside a terminal opened from here): a new shell in the same working folder
on the same machine. In an editor tab, **Split Right (Same Folder)** and **Split Down (Same
Folder)** open it in a new editor group to the right or below; in the terminal panel, which
splits side by side only, **Split (Same Folder)**. VS Code's own editor split of one of these
terminals (the tab's **Split Right / Down / Up / Left**, the title bar's split button) does the
same: VS Code copies the terminal, which would attach to the same agent again, so the copy is
swapped for a new shell in that folder. (VS Code's **Split Terminal** opens its default shell, on
this computer.)

Git (branch, changes, remotes) is read on the terminal's own machine through herdr-core (`machine.exec`), never on this
computer for a sandbox's repo: when a folder is first seen, then at most every 20 s while the
view is visible. Machines herdr-core cannot reach are marked **away**.

## Files

The **Files** view (below Repos) shows one card's folder as a tree. Click a file to open it.

- **It follows the active card**: the card you last clicked (its heading, a row, or +), or the
  card whose terminal tab you focus.
- **Pin it** (the pin in the view's title bar) to keep its folder while you use other cards; the
  pinned icon follows the active card again. The view's title says which card it shows, and
  **pinned** while it is. Unpin (or click the card while following) to move it.
- **Where it starts**: the last button group in the Repos header picks the card's folder (the
  default), the card's machine's `/workspaces`, or its `/`. The title says `/` or `/workspaces`
  when it isn't the card's folder. Kept per window. A folder that isn't there says so in the tree.
- In Repos, the active card is outlined.
- **Where files come from**: a folder on this computer opens as a local folder, with every
  language feature. So does a folder in a devc-sbx sandbox that is mounted from this computer
  (`--host`: the workspace at `/workspaces`; `--volume`: `/host`), when that folder exists here.
  Anything else is read and written on its machine through herdr-core (`hc-files://<machine>/<path>`,
  tabs read `<machine> › <path>`), with VS Code's single-file features only. Its open editors
  reload when the file changes there (checked every 5 s). A local card folder's tree updates as
  files come and go; any other tree (a machine's, or `/` and `/workspaces`) is listed again every
  10 s while shown.
- **New Terminal Here** (a folder's terminal icon on hover, or right-click; a file's folder; the
  title bar's **…** for the top): a shell in that folder on the card's machine. A sandbox folder
  shown from this computer opens in the sandbox, at its path there.
- Right-click for **New File…**, **New Folder…**, **Rename…** (<kbd>F2</kbd>), **Delete**
  (<kbd>Delete</kbd>; local files go to the trash, a machine's are deleted for good) and **Copy
  Path**. The title bar's **…** has **Open Folder in New Window** for a local folder.
- The folder shown is kept per window, and stays when its card goes away.

A machine's files need a POSIX `sh` and coreutils there (GNU or BSD). Files over 8 MB can't be
read or written through herdr-core.

## Requirements

`hc` (herdr-core) on this computer. It is started as `hc connect`; set `devcSidebar.hcPath` if it
is neither on VS Code's `PATH` nor in `~/.local/bin`.

## Settings

| Setting | Default | |
| --- | --- | --- |
| `devcSidebar.hcPath` | `hc` | The herdr-core CLI: a name on `PATH` or an absolute path (application scope). |

## Not yet

A card's changed files, the Commits / Changes sections, Fetch / Pull / Push, Not in use, repo
colors and tags: see
`.plans/devc-sidebar-extension.md`.

## Development

Self-contained like the other extensions in `extensions/`. Node 24 (see `.nvmrc`).

```sh
npm install
npm run build
npm run unit           # model, git, hc and hcFiles suites, no VS Code needed
npm run package:dev    # builds devc-sidebar-vscode-dev.vsix and installs it with `code`
```
