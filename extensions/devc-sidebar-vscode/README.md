# devc Sidebar

devc web's repo cards in a VS Code sidebar. The **Repos** view (the **devc** activity-bar icon)
shows every live [herdr-core](https://herdr.dev) terminal on this computer and on every machine
its `hc` has added (devc-sbx sandboxes, devc containers, SSH hosts), as a card per repo checkout.

- **A card** is a repo or worktree folder on one machine: its name, the repo it belongs to (for a
  worktree, left out in By repo's box for it), its branch (after a branch icon; a folder named for
  its branch shows only the branch), its machine (when the grouping mixes machines), and the git mark as devc
  web draws it: **● N** changes to commit, **↑N** to push, **↓N** to pull. Click a part to act
  on it, with git run on the card's machine (in a sandbox, in the sandbox): **↑** pushes (after
  asking), **↓** pulls (fast-forward only), **●** opens the checkout in Source Control (see
  below). Terminals outside any
  repo get a **folder card** per working folder and machine (dashed, with the folder's parent
  where a repo card shows its branch); By repo boxes them as **Folders**, per machine. A
  terminal's folder is its foreground program's, so a card's terminals move with `cd`.
- **Rows** are the card's terminals: agents first, most urgent first (Needs you, Done, Working,
  Idle) with how long they have been in that state, then shells. The mark is the agent's own
  (Claude Code, Copilot, pi, OpenCode), colored by its state.
- **Cards are ranked** as devc web ranks them: the most urgent agent first, then cards with work
  to commit or push, then the rest; the card that changed last first within a rank.
- **This computer** is always its own section at the bottom of the view, whatever the grouping,
  so this computer's cards never mix with machines' (containers, sandboxes, SSH hosts). It is only
  as tall as its cards, at most half the view; the machines above scroll on their own. Its
  heading has its own **This workspace** toggle, kept per window apart from the machines' one.
- **Group** the machines' cards with the header's toggle: List (every card together), By machine,
  By repo (each repo with its worktrees). This computer's cards follow By repo too, and are one
  list otherwise. Click a box's heading to fold it. Both are remembered.
- **This workspace** (the header's folder toggle, for machines; This computer's heading has its
  own) keeps only the cards related to this window's
  workspace folders: on this computer, the folders' repos, their worktrees and terminals inside
  them; on any machine, a checkout whose git remote matches a workspace repo's
  (`git@github.com:o/r.git` and `https://github.com/o/r` are the same remote). A folder that is
  a devc-sbx sandbox's home, inside it or around it (as `devc-sbx ls --json` lists the homes)
  brings every card on that sandbox's machine (`devc-sbx-<name>`); a single repo under the home's
  `mount/` does not, and matches by remote as above. Kept per window.
- **Workspace repos with no terminal** show as an empty card; its **+** starts a shell there.
- **Sandboxes** (a folded section at the bottom, above This computer): the repos and worktrees under a devc machine's
  (`devc-*`) `/workspaces`, at most 3 deep, as a tree per repo: its main checkout heads it (name,
  branch, and a card's actions), its worktrees under it by name, folded until the repo is opened.
  One that has a card is still listed, dashed and marked **In use** (click it to go to its card).
  Its **+** starts a shell there, which makes it a card; it also offers New worktree. A machine
  with nothing under `/workspaces` (a new `--volume` sandbox) lists `/workspaces` itself, with only
  **+**, so its first shell (to clone with) has somewhere to start; once a card is for
  `/workspaces`, it is In use's and leaves Sandboxes. With
  more than one machine, a group per machine. While it is open (and the view shows), each repo's
  main checkout has the git mark too, and an open repo's worktrees, acting as In use's does: one `machine.exec` per machine runs
  `git status` in all of its folders, when opened, then every minute, and on **Refresh**.
  Folded, nothing is read.
- **Past sessions** (a card's or a Sandboxes row's clock, on hover): a drawer under it lists the
  Claude sessions that started in its folder or below, newest first (at most 20), read from the
  machine's `~/.claude/projects` (or `$CLAUDE_CONFIG_DIR`) with one `machine.exec` each time it is
  opened. Each shows its title (Claude's custom or own title, else the last prompt) and age; one a
  live Claude process has open in a terminal is marked **Running**, and clicking it opens that
  terminal. Clicking any other resumes it: a new shell in the folder it started in, on its machine,
  running `exec claude --resume <id>`.
- **Fetch:** ↑ and ↓ are as of the last `git fetch`. **Refresh** fetches every repo with a card
  (once per repo, worktrees share it; Sandboxes' too while it is open), on its machine, never
  asking for credentials. With VS Code's `git.autofetch` on, the same runs every
  `git.autofetchPeriod` seconds while the view shows. Found with `find`
  on the machine when it connects, then every 5 minutes while the view shows, and on
  Refresh. This workspace keeps only the workspace's sandboxes'.

Click a row to attach to its terminal in an editor tab (`devcSidebar.terminalLocation`: `panel`
for the terminal panel) (`hc attach`; ctrl+\ detaches,
and closing the VS Code terminal leaves the herdr-core terminal running). VS Code keeps these
terminals where they were, in the panel or an editor group, over a reload or restart, and attaches
again (as its other terminals, with `terminal.integrated.enablePersistentSessions`). Click a card's heading
for its most urgent row. Hover a card for **+** (a new shell in its folder, on its machine), a row
for a trash can (end it, after asking: its program stops, unlike closing the VS Code terminal).

**Paste an image** (macOS): ⌘V in one of these terminals with an image on the clipboard (a
screenshot, a copied picture) saves it on the terminal's machine, under `/tmp/devc-paste`, and
pastes its path; Claude Code takes a pasted image path as the image, wherever it runs (this
computer, a sandbox, another machine). The clipboard keeps the image. Each paste removes that
machine's earlier pastes older than a day. Over 8 MB, the image goes as a JPEG. With no image
on the clipboard, or files copied in Finder, ⌘V pastes as always.

**New worktree** (hover any repo card, a main checkout's or a worktree's), in three steps, Back
going to the one before; `git worktree add` runs on the card's machine:

1. **Source**: a local or remote branch (refreshed by a fetch while the list is open), the card's
   branch first in line; a card on no branch offers its commit too.
2. **Branch**: the worktree's local branch, the source's name unless another is typed (`origin/x`
   gives `x`). Refused: a branch a worktree is already on, and an existing branch other than the
   source. A remote source's own name tracks it; any other new name tracks nothing.
3. **Folder**: the branch, a `/` as `-`, unless another is typed; refused when it exists. It goes
   in `<main checkout>.worktrees/`; for a bare repo in a hidden folder (`proj/.bare`), in `proj/`
   beside it; for another bare repo (`app.git`), in `app.worktrees/`.

A shell opens in the new worktree, so its card shows.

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

## Source Control

A card's **●** adds its checkout to VS Code's Source Control view, with git run on the card's
machine through herdr-core (a sandbox's in the sandbox, another machine's there), so checkouts
VS Code's own Git can't see work as its do. A checkout stays listed, over reloads, until **Close
Repository** (in the view's **⋯**); one VS Code's Git already has (this computer's, in the
workspace) is left to it, and ● just shows the view.

- **Merge Changes**, **Staged Changes** and **Changes** (untracked files in Changes). Click a
  file for its diff (staged: HEAD against the index; changed: the index against the file); its
  buttons open it, stage, unstage or discard (after asking). A group's buttons act on all of it,
  or show it in one multi-file diff; **View All Changes** at the top shows everything against HEAD.
- **Commit** (⌘Enter in the message box, or ✓): commits what is staged; with nothing staged, asks
  to stage everything first, as VS Code's Git does (`git.enableSmartCommit`,
  `git.smartCommitChanges` and `git.postCommitCommand` are followed). An empty message box asks
  for one. A merge's message fills the box; during a rebase, ⌘Enter continues it.
- **⋯** has the rest: Commit (Staged / All / Amend), Undo Last Commit, Abort Merge or Rebase,
  Continue Rebase; Stage / Unstage / Discard All; Sync, Pull, Pull (Rebase), Push, Push (Force with
  Lease), Publish Branch, Fetch (Prune / All Remotes); Checkout to (branches, remote branches and
  tags; offers to stash local changes in the way), Create Branch (From), Rename, Delete (force,
  after asking, when not merged), Merge, Rebase; Stash (Include Untracked), Apply / Pop (latest or
  picked), Drop, Drop All; Create / Delete / Push Tags; Add / Remove Remote; Open Terminal Here;
  Show Git Log (every git command run, in the **devc Git** output).
- The status bar shows the checkout's branch (click to check out) and sync (↓ ↑; Publish for a
  branch with no upstream). Editors of its files get quick diff in the gutter, and its changed
  files get letters (M, A, D, U, …) in the explorer and Files.

Network commands run with `GIT_TERMINAL_PROMPT=0`: one that would ask for a password fails
instead, saying why. Diffs and new editors open in the active tab group, even one VS Code locked
for terminals. The view reads each checkout's status every 10 s while the window has focus, on
saving a file, and after every action.

## Files

The **Files** view (below Repos) shows one card's folder as a tree. Click a file to open it.

- **It follows the active card**: the card you last clicked (its heading, a row, or +), or the
  card in front: the one whose terminal you focus (an editor tab or the panel's), or whose folder
  holds the active tab's file (a tab of no card's file changes nothing).
- **Pin it** (the pin in the view's title bar) to keep its folder while you use other cards; the
  pinned icon follows the active card again. The view's title says which card it shows; the
  title bar's icon says whether it's pinned. Unpin (or click the card while following) to move it.
- **Where it starts**: the last button group in the Repos header picks the card's folder (the
  default; **Active**), **Focused**, or the card's machine's `/` (**Root**). Focused lists a few folders at the top, each
  its own tree: on a machine (a container, a sandbox) its `~`, `/host` and `/workspaces`, those
  that are there; on this computer, the folders of its cards that have terminals (`~` for home; a
  folder inside another listed one is left out). Focused's folders can't be renamed or deleted, and
  the title bar's New File, New Folder, Copy Path and New Terminal are for one folder, so they hide;
  right-click one instead. The view's title says the card and its machine; the radio says where it
  starts, and the pin icon whether it's pinned. Kept per window. A folder that isn't there says so in the tree.
- In Repos, the active card is outlined.
- **Where files come from**: a folder on this computer opens as a local folder, with every
  language feature. So does a folder in a devc-sbx sandbox that is mounted from this computer
  (`--host`: the workspace at `/workspaces`; `--volume`: `/host`), when that folder exists here.
  Anything else is read and written on its machine through herdr-core (`hc-files://<machine>/<path>`,
  tabs read `<machine> › <path>`), with VS Code's single-file features only. Its open editors
  reload when the file changes there (checked every 5 s). A local card folder's tree updates as
  files come and go; any other tree (a machine's, `/`, or Focused) is listed again every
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
| `devcSidebar.terminalLocation` | `editor` | Where a clicked terminal opens: `editor` or `panel`. |
| `devcSidebar.windowTitle` | `null` (off) | The window title for the card in front; see Window title. |

## Window title

Set `devcSidebar.windowTitle` (for example `${branch}${separator}${machine} (${rootNameShort})`)
and the window title follows the card in front: the one whose terminal is focused (an editor tab
or the panel's), or the one whose folder holds the active tab's file (on this computer, a
machine's `hc-files:`, or a sandbox's folder mounted here). `${folder}`, `${branch}` (the folder
name off a branch), `${project}` (the repo's name), `${machine}` (empty on this computer) and
`${title}` (what the terminal's program says it's doing; empty for a file) are filled in; any
other `${…}` is VS Code's own. A tab that's no card's (a settings page, a terminal not from here)
leaves the title as it is; a file outside every card restores the workspace's own title.

VS Code has no API for the title, only the `window.title` setting, so this rewrites that setting's
workspace value, the only one that is the window's alone (a user-level value is every window's).
In a `.code-workspace` (saved, or untitled in VS Code's storage) `devcSidebar.windowTitle` can be
set anywhere. In a window opened on a folder, `window.title` lives in the folder's
`.vscode/settings.json`: set `devcSidebar.windowTitle` in that file and the title is written there
too (set only in user settings, folder windows are left alone). A window with no folder open has no
value of its own, so no title. A title you set by hand meanwhile is kept, and restored when no card
is in front. Turn on one extension's window title per workspace:
herdr-vscode's `herdr.windowTitle` and devc-vscode's `devc-vscode.windowTitle` write the same
setting.

## Not yet

A card's changed files, the Commits / Changes sections, Fetch / Pull / Push, repo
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
