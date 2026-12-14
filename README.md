# devc-vscode

Five separate VS Code extensions, each in its own folder under `extensions/` with its own `package.json`, lockfile,
build, tests and `.vscode/` launch configuration. They share nothing at build time; open the
folder you're working on in VS Code and press <kbd>F5</kbd>.

- [`extensions/devc-vscode/`](extensions/devc-vscode/README.md): dev containers and SSH hosts in VS Code (files,
  terminals, agents, devc web).
- [`extensions/herdr-vscode/`](extensions/herdr-vscode/README.md): herdr sessions, spaces, agents and panes in VS Code.
- [`extensions/workspace-folders-vscode/`](extensions/workspace-folders-vscode/README.md): an Explorer view of pinned repos and worktrees, ticked to open as workspace folders.
- [`extensions/remote-files-vscode/`](extensions/remote-files-vscode/README.md): browse and edit files in running dev containers and on SSH hosts.
- [`extensions/devc-sidebar-vscode/`](extensions/devc-sidebar-vscode/README.md): devc web's repo cards in a webview sidebar, over herdr-core (`hc`) on this machine and its sandboxes.

Plans live in [`.plans/`](.plans/PLAN.md).
