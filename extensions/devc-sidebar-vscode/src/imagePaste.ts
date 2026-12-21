// Pasting an image into a herdr-core terminal (macOS). The program in it (an agent, often in a
// sandbox or on another machine) can't see this computer's clipboard, so ⌘V there saves the
// clipboard's image on the terminal's machine, under PASTE_DIR, and pastes its path: Claude Code
// takes a pasted image path as the image. The path goes in through VS Code's own terminal paste
// (bracketed, like any paste; extensions' sendText can't bracket), with the path on the clipboard
// for a moment and the image put back after. Each paste first removes that machine's pastes older
// than a day: nothing cleans /tmp in a long-lived sandbox. With no image, ⌘V pastes as always.

import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { MAX_BYTES, type HcFiles } from './hcFiles';
import { machineOf } from './model';
import type { HcClient, HcExecResult } from './hc';
import type { AttachTerminals } from './terminals';

export const PASTE_DIR = '/tmp/devc-paste';

/** Makes PASTE_DIR and removes pastes in it older than a day (GNU and BSD find). */
export const CLEAN_SCRIPT = `mkdir -p '${PASTE_DIR}' && find '${PASTE_DIR}' -type f -name 'paste-*' -mmin +1440 -exec rm -f {} + ; exit 0`;

/** `paste-20261218-142305-a1b2c3.png`: sorts by time, unique within a second. */
export function pasteName(now: Date, ext: string, rand: string): string {
	const p = (n: number) => String(n).padStart(2, '0');
	return `paste-${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}-${rand}.${ext}`;
}

/** Writes the clipboard's image to argv[1] as PNG: "ok", or "none" (no image, or files copied in Finder). */
const SAVE_IMAGE = [
	'on run argv',
	'set kinds to {}',
	'repeat with k in (clipboard info)',
	'set end of kinds to item 1 of k',
	'end repeat',
	'if kinds contains «class furl» then return "none"',
	'try',
	'set d to the clipboard as «class PNGf»',
	'on error',
	'return "none"',
	'end try',
	'set f to open for access (POSIX file (item 1 of argv)) with write permission',
	'set eof f to 0',
	'write d to f',
	'close access f',
	'return "ok"',
	'end run',
];

const PUT_IMAGE = ['on run argv', 'set the clipboard to (read (POSIX file (item 1 of argv)) as «class PNGf»)', 'end run'];

function run(cmd: string, args: string[]): Promise<string> {
	return new Promise((resolve, reject) => {
		execFile(cmd, args, { timeout: 10000 }, (err, stdout) => (err ? reject(err) : resolve(stdout.trim())));
	});
}

const osascript = (lines: string[], ...argv: string[]) => run('osascript', [...lines.flatMap((l) => ['-e', l]), ...argv]);

const CONTEXT = 'devcSidebar.hcTerminal';

export class ImagePaste implements vscode.Disposable {
	private readonly subs: vscode.Disposable[];

	constructor(private readonly terminals: AttachTerminals, private readonly client: HcClient, private readonly files: HcFiles) {
		const update = () => void vscode.commands.executeCommand('setContext', CONTEXT, this.terminals.addressOf(vscode.window.activeTerminal) !== undefined);
		update();
		this.subs = [
			vscode.window.onDidChangeActiveTerminal(update),
			terminals.onDidResolve(update),
			vscode.commands.registerCommand('devcSidebar.terminal.paste', () => this.paste()),
		];
	}

	private async paste(): Promise<void> {
		const address = this.terminals.addressOf(vscode.window.activeTerminal);
		const png = join(tmpdir(), `devc-paste-${randomBytes(4).toString('hex')}.png`);
		const made: string[] = [png];
		try {
			if (!address || process.platform !== 'darwin' || (await osascript(SAVE_IMAGE, png).catch(() => 'none')) !== 'ok') {
				await vscode.commands.executeCommand('workbench.action.terminal.paste');
				return;
			}
			const machine = machineOf(address);
			let file = png;
			let ext = 'png';
			if ((await stat(png)).size > MAX_BYTES) {
				// Over herdr-core's write limit: a JPEG is far smaller.
				file = png.replace(/\.png$/, '.jpg');
				made.push(file);
				await run('sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', '80', png, '--out', file]);
				ext = 'jpg';
			}
			const data = await readFile(file);
			if (data.byteLength > MAX_BYTES) {
				void vscode.window.showErrorMessage('The image is over 8 MB, more than herdr-core writes, even as a JPEG.');
				return;
			}
			const path = `${PASTE_DIR}/${pasteName(new Date(), ext, randomBytes(3).toString('hex'))}`;
			await this.client.call<HcExecResult>('machine.exec', { argv: ['sh', '-c', CLEAN_SCRIPT], timeout: 30, ...(machine ? { on: machine } : {}) });
			await this.files.write(machine, path, data);
			await vscode.env.clipboard.writeText(path);
			try {
				await vscode.commands.executeCommand('workbench.action.terminal.paste');
			} finally {
				await osascript(PUT_IMAGE, png).catch(() => undefined);
			}
		} catch (err) {
			void vscode.window.showErrorMessage(`Couldn't paste the image: ${err instanceof Error ? err.message : String(err)}`);
		} finally {
			for (const f of made) {
				void rm(f, { force: true });
			}
		}
	}

	dispose(): void {
		for (const s of this.subs) {
			s.dispose();
		}
	}
}
