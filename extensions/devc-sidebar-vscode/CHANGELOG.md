# Change Log

## Unreleased

- Past sessions: a clock on every card (and Sandboxes row) opens a drawer of the Claude sessions started in its folder, newest first, with their age; a click resumes one (`claude --resume`) in a new terminal there, or opens the terminal it is running in.
- New worktree is on every repo card (worktrees too, and Sandboxes) and takes three steps, with Back: a source branch (local or remote, fetched while open; the card's first in line), the local branch (the source's name by default; refused when a worktree is on it or it exists and is not the source), and the folder (the branch, `/` as `-`; refused when it exists). A remote-only branch was made anew from HEAD before, even spelled right; picked as the source now, its name tracks it. A bare repo in a hidden folder (`proj/.bare`) gets its worktrees beside it in `proj/`.
- Source Control: a card's ● adds its checkout to VS Code's Source Control view, git run on its machine (sandboxes included): Merge / Staged / Changes with stage, unstage and discard, commit (smart commit, amend, undo), pull, push, sync, publish, fetch, branches (checkout, create, rename, delete, merge, rebase), stash, tags, remotes, a status bar branch and sync, quick diff and file decorations. It replaces the ● multi-file diff, which is now View All Changes there. Diffs open in the active tab group, even one locked for terminals.
- ⌘V pastes an image into a herdr-core terminal (macOS): saved on the terminal's machine under `/tmp/devc-paste` and pasted as its path, which Claude Code takes as the image. Pastes older than a day are removed as new ones come.
- A clicked terminal opens in an editor tab; `devcSidebar.terminalLocation: "panel"` keeps the terminal panel.
- By machine: This computer is pinned to the bottom of the view, as tall as it needs (at most half); the machines above scroll on their own.
- This workspace toggle: only cards related to this window's workspace folders, on this computer and on any machine (matched by path, worktree or git remote URL).
- This workspace knows devc-sbx homes: a window opened on a sandbox's home (or around it) shows every card on the sandbox's `devc-sbx-<name>` machine, repos or not.
- A workspace repo with no terminal shows as an empty card that opens a new shell.
- The Files view: the active card's folder as a tree (the card last clicked, or whose terminal tab is focused). Pin it to keep its folder while using other cards. This computer's folders, and a devc-sbx sandbox's folders mounted from here, open as local files; other machines' open through herdr-core (`hc-files:`), and open editors reload when the file changes there.
- Other terminals is gone: terminals outside any repo get a card per working folder (and machine), like repo cards, so Files shows that folder. By repo boxes them as Folders.
- Files can start at the card's folder, its machine's `/` or its `/workspaces` (a button group in the Repos header).
- Tooltips on every button, row and card show reliably: the page no longer redraws when nothing changed, and draws its own tooltip.
- Ending a terminal is a trash can, not ×: it stops the program, where closing a tab only detaches.
- A folder card leaves out its parent when that's only `/`.
- Files: New Terminal Here on a folder: a shell there on the card's machine (a sandbox's, in the sandbox).
- Split Right / Split Down (Same Folder) in an editor terminal's context menu, Split (Same Folder) in the panel's: a new shell where that terminal's program is.
- VS Code's own editor split of a sidebar terminal opens a new shell in the same folder, not a second view of the same agent.
- This computer is always its own section, whatever the grouping, with its own This workspace toggle (the header's is for machines).
- Sandboxes: a devc machine's repos and worktrees under /workspaces, a tree per repo: the main checkout heads it with a card's actions (+ for a shell, New worktree, the git mark), its worktrees under it, folded until opened. Those with a card stay listed, dashed and marked In use, which goes to the card.
- Less text on cards: no agent status counts (the rows show them), no repo in By repo's boxes, and a folder named for its branch shows only the branch icon and name. By repo's box icon is a folder with a branch inside, no longer the same as the branch icon.
- Sandboxes is a folded section of its own at the bottom, above This computer and drawn like it, in every grouping (a group per machine when there are several).
- Terminals come back over a reload or restart of VS Code, where they were (they were transient). A restored terminal is recognized by its process (`hc attach <address>`), since VS Code restores it without its launch config: its card is outlined when focused, and its row opens it rather than a second one.
- Section and box headings show their card count only while folded.
- The git mark acts: ↑ pushes (after asking), ↓ pulls (fast-forward only), ● opens the uncommitted changes in a multi-file diff, on any machine.
- Hover-only buttons sit left of the git mark, a row's state and its age, so those never move.
- Sandboxes cards show the git mark (and act on it) while the section is open (a repo's worktrees while it is open too): one `git status` pass per machine, every minute, and on Refresh; nothing while folded.
- Refresh fetches every card's repo (Sandboxes' while open), on its machine; with `git.autofetch` on, so does the background, every `git.autofetchPeriod`.
- The active card follows the editor: focusing a terminal tab (even the one already active) or a file's tab outlines its card, as the window title already followed. After a reload, the editor in front outlines its card at once.
- The first drawing waits (up to 3 s) for every card's repo and the sandbox list, so cards no longer show as plain folders and then move into their repos' boxes. Git is read faster to make that quick: a folder's repo, branch and remotes first, its counts after; background `machine.exec`s run side by side on a few connections of their own (one connection runs its calls in turn, so one big repo's slow `git status` held up every card, and the Files view).
- Window title (`devcSidebar.windowTitle`, off by default; `.code-workspace`s, saved or untitled, and folder windows whose `.vscode/settings.json` sets it): follows the card in front, its focused terminal or the active tab's file, with `${folder}`, `${branch}`, `${project}`, `${machine}` and `${title}`.
- A card's branch has a branch icon in front of it.
- New editor terminals open in the tab group last active, even when an editor window on another monitor was used before.
- Clicking an empty card no longer starts a shell (its + does); it only makes the card active.
- Files: Focused replaces /workspaces: a machine's ~, /host and /workspaces (those there), or this computer's folders with terminals, each its own tree. The radio's tooltips say Active, Focused and Root; the view's title no longer repeats where it starts or that it's pinned.
- New worktree on a main checkout's card: `git worktree add` into `<checkout>.worktrees/<branch>` on its machine, then a shell there.
- Show Files is gone from cards: Files follows the card clicked.

## 0.0.1

- The Repos view: devc web-style repo cards for every herdr-core terminal, git marks read on each machine, List / By machine / By repo grouping, attach, new terminal, end.
