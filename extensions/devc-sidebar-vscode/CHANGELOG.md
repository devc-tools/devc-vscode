# Change Log

## Unreleased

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
- New worktree on a main checkout's card: `git worktree add` into `<checkout>.worktrees/<branch>` on its machine, then a shell there.
- Show Files is gone from cards: Files follows the card clicked.

## 0.0.1

- The Repos view: devc web-style repo cards for every herdr-core terminal, git marks read on each machine, List / By machine / By repo grouping, attach, new terminal, end.
