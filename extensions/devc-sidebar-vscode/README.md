# devc Sidebar

devc web's repo cards in a VS Code sidebar. The **Repos** view (the **devc** activity-bar icon)
shows every live [herdr-core](https://herdr.dev) terminal on this computer and on every machine
its `hc` has added (devc-sbx sandboxes, devc containers, SSH hosts), as a card per repo checkout.

- **A card** is a repo or worktree folder on one machine: its name, the repo it belongs to (for a
  worktree), its branch, its machine (when the grouping mixes machines), and the git mark as devc
  web draws it: **● N** changes to commit, **↑N** to push, **↓N** to pull. Terminals outside any
  repo share an **Other terminals** card per machine.
- **Rows** are the card's terminals: agents first, most urgent first (Needs you, Done, Working,
  Idle) with how long they have been in that state, then shells. The mark is the agent's own
  (Claude Code, Copilot, pi, OpenCode), colored by its state.
- **Cards are ranked** as devc web ranks them: the most urgent agent first, then cards with work
  to commit or push, then the rest; the card that changed last first within a rank.
- **Group** with the header's toggle: List (every card together), By machine (this computer
  last), By repo (each repo with its worktrees). Click a box's heading to fold it. Both are
  remembered.
- **This workspace** (the header's folder toggle) keeps only the cards related to this window's
  workspace folders: on this computer, the folders' repos, their worktrees and terminals inside
  them; on any machine, a checkout whose git remote matches a workspace repo's
  (`git@github.com:o/r.git` and `https://github.com/o/r` are the same remote). Kept per window.
- **Workspace repos with no terminal** show as an empty card; click it for a new shell there.

Click a row to attach to its terminal in VS Code's terminal panel (`hc attach`; ctrl+\ detaches,
and closing the VS Code terminal leaves the herdr-core terminal running). Click a card's heading
for its most urgent row. Hover a card for **+** (a new shell in its folder, on its machine), a row
for **×** (end it, after asking).

Git (branch, changes, remotes) is read on the terminal's own machine through herdr-core (`machine.exec`), never on this
computer for a sandbox's repo: when a folder is first seen, then at most every 20 s while the
view is visible. Machines herdr-core cannot reach are marked **away**.

## Requirements

`hc` (herdr-core) on this computer. It is started as `hc connect`; set `devcSidebar.hcPath` if it
is neither on VS Code's `PATH` nor in `~/.local/bin`.

## Settings

| Setting | Default | |
| --- | --- | --- |
| `devcSidebar.hcPath` | `hc` | The herdr-core CLI: a name on `PATH` or an absolute path (application scope). |

## Not yet

Files (opening a card's repo and changed files in editors, with language features), the Commits /
Changes sections, Fetch / Pull / Push, Not in use, repo colors and tags: see
`.plans/devc-sidebar-extension.md`.

## Development

Self-contained like the other extensions in `extensions/`. Node 24 (see `.nvmrc`).

```sh
npm install
npm run build
npm run unit           # model, git and hc suites, no VS Code needed
npm run package:dev    # builds devc-sidebar-vscode-dev.vsix and installs it with `code`
```
