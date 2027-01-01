// kilocode_change - new file
import { execFile } from "child_process"
import * as fs from "fs/promises"
import * as os from "os"
import * as path from "path"
import { promisify } from "util"
import * as vscode from "vscode"

import { t } from "../../i18n"

const execFileAsync = promisify(execFile)
const CAPTURE_TIMEOUT_MS = 120_000

export type CaptureOutcome =
	| { status: "ok"; image: string }
	| { status: "cancelled" }
	| { status: "unavailable" }
	| { status: "failed"; error: string }

export interface CaptureScreenshotDeps {
	execFile: typeof execFileAsync
	showWarningMessage: typeof vscode.window.showWarningMessage
	withProgress: typeof vscode.window.withProgress
	platform: NodeJS.Platform
	tmpdir: () => string
	readFile: typeof fs.readFile
	unlink: typeof fs.unlink
	stat: typeof fs.stat
	now: () => number
}

export function linuxCaptureCandidates(outFile: string): { cmd: string; args: string[] }[] {
	return [
		{ cmd: "gnome-screenshot", args: ["-a", "-f", outFile] },
		{ cmd: "import", args: [outFile] },
	]
}

export function darwinCaptureCommand(outFile: string): { cmd: string; args: string[] } {
	return { cmd: "screencapture", args: ["-i", "-t", "png", outFile] }
}

export function windowsCaptureCommand(outFile: string): { cmd: string; args: string[] } {
	const script = [
		"Add-Type -AssemblyName System.Windows.Forms",
		"Add-Type -AssemblyName System.Drawing",
		"Start-Process 'ms-screenclip:'",
		"$deadline = (Get-Date).AddSeconds(90)",
		"do {",
		"  Start-Sleep -Milliseconds 400",
		"  $img = [System.Windows.Forms.Clipboard]::GetImage()",
		"  if ($null -ne $img) {",
		"    $img.Save($args[0], [System.Drawing.Imaging.ImageFormat]::Png)",
		"    exit 0",
		"  }",
		"} while ((Get-Date) -lt $deadline)",
		"exit 1",
	].join("; ")

	return {
		cmd: "powershell.exe",
		args: ["-NoProfile", "-STA", "-ExecutionPolicy", "Bypass", "-Command", script, outFile],
	}
}

export function encodeImageBuffer(buffer: Buffer, ext = ".png"): string {
	const normalized = ext.toLowerCase()
	const mime =
		normalized === ".jpg" || normalized === ".jpeg"
			? "image/jpeg"
			: normalized === ".webp"
				? "image/webp"
				: "image/png"
	return `data:${mime};base64,${buffer.toString("base64")}`
}

async function fileHasBytes(statFn: typeof fs.stat, filePath: string): Promise<boolean> {
	try {
		const info = await statFn(filePath)
		return info.isFile() && info.size > 0
	} catch {
		return false
	}
}

async function runCapture(
	deps: CaptureScreenshotDeps,
	outFile: string,
): Promise<"ok" | "cancelled" | "unavailable" | "failed"> {
	const commands =
		deps.platform === "darwin"
			? [darwinCaptureCommand(outFile)]
			: deps.platform === "win32"
				? [windowsCaptureCommand(outFile)]
				: linuxCaptureCandidates(outFile)

	let sawTool = false
	for (const command of commands) {
		try {
			await deps.execFile(command.cmd, command.args, { timeout: CAPTURE_TIMEOUT_MS })
			sawTool = true
			if (await fileHasBytes(deps.stat, outFile)) {
				return "ok"
			}
			return "cancelled"
		} catch (error) {
			const err = error as NodeJS.ErrnoException & { code?: string | number; status?: number }
			if (err.code === "ENOENT") {
				continue
			}
			sawTool = true
			if (await fileHasBytes(deps.stat, outFile)) {
				return "ok"
			}
			const exitCode = err.status ?? err.code
			if (exitCode === 1 || exitCode === "1") {
				return "cancelled"
			}
			return "failed"
		}
	}

	return sawTool ? "cancelled" : "unavailable"
}

function defaultDeps(): CaptureScreenshotDeps {
	return {
		execFile: execFileAsync,
		showWarningMessage: vscode.window.showWarningMessage.bind(vscode.window),
		withProgress: vscode.window.withProgress.bind(vscode.window),
		platform: process.platform,
		tmpdir: os.tmpdir,
		readFile: fs.readFile,
		unlink: fs.unlink,
		stat: fs.stat,
		now: Date.now,
	}
}

export async function captureScreenshotWithComment(
	overrides: Partial<CaptureScreenshotDeps> = {},
): Promise<CaptureOutcome> {
	const deps = { ...defaultDeps(), ...overrides }
	const outFile = path.join(deps.tmpdir(), `deeptask-screenshot-${deps.now()}.png`)

	const status = await deps.withProgress(
		{
			location: vscode.ProgressLocation.Notification,
			title: t("common:screenshot.progress"),
			cancellable: false,
		},
		async () => runCapture(deps, outFile),
	)

	if (status !== "ok") {
		if (status === "unavailable") {
			await deps.showWarningMessage(t("common:screenshot.unavailable"))
		} else if (status === "failed") {
			await deps.showWarningMessage(t("common:screenshot.failed"))
		}
		await deps.unlink(outFile).catch(() => undefined)
		if (status === "failed") {
			return { status: "failed", error: "capture-failed" }
		}
		return { status }
	}

	try {
		const buffer = await deps.readFile(outFile)
		const image = encodeImageBuffer(Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer), ".png")
		// Return the image before any comment UI. A native showInputBox here
		// blocked selectedImages, so a comment box without focus made the
		// screenshot look like it vanished.
		return {
			status: "ok",
			image,
		}
	} catch (error) {
		await deps.showWarningMessage(t("common:screenshot.failed"))
		return { status: "failed", error: error instanceof Error ? error.message : String(error) }
	} finally {
		await deps.unlink(outFile).catch(() => undefined)
	}
}

export async function promptScreenshotComment(
	showInputBox: typeof vscode.window.showInputBox = vscode.window.showInputBox.bind(vscode.window),
): Promise<string | undefined> {
	const comment = await showInputBox({
		title: t("common:screenshot.commentTitle"),
		prompt: t("common:screenshot.commentPrompt"),
		placeHolder: t("common:screenshot.commentPlaceholder"),
		ignoreFocusOut: true,
	})
	const trimmed = comment?.trim()
	return trimmed ? trimmed : undefined
}
