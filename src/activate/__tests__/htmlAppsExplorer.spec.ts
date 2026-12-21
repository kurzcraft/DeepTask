import { beforeEach, describe, expect, it, vi } from "vitest"
import * as vscode from "vscode"

import {
	findHtmlAppUris,
	htmlAppLabel,
	HtmlAppsProvider,
	OPEN_HTML_APP_COMMAND,
	openHtmlAppInEditor,
	rewriteHtmlAppResources,
	sortHtmlAppUris,
} from "../htmlAppsExplorer"

vi.mock("vscode", () => {
	class Uri {
		constructor(
			public readonly scheme: string,
			public readonly fsPath: string,
		) {}
		static file(fsPath: string) {
			return new Uri("file", fsPath)
		}
		static joinPath(base: Uri, ...segments: string[]) {
			const joined = [base.fsPath, ...segments].join("/").replace(/\/+/g, "/")
			return new Uri(base.scheme, joined)
		}
		with(change: { scheme?: string }) {
			return new Uri(change.scheme ?? this.scheme, this.fsPath)
		}
		toString() {
			return `${this.scheme}://${this.fsPath}`
		}
	}
	class RelativePattern {
		constructor(
			public readonly base: unknown,
			public readonly pattern: string,
		) {}
	}
	class EventEmitter<T = unknown> {
		event = vi.fn()
		fire = vi.fn()
		dispose = vi.fn()
	}
	return {
		Uri,
		RelativePattern,
		EventEmitter,
		ViewColumn: { Active: 1 },
		TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
		ThemeIcon: class ThemeIcon {
			constructor(public readonly id: string) {}
		},
		TreeItem: class TreeItem {
			resourceUri?: unknown
			tooltip?: string
			contextValue?: string
			iconPath?: unknown
			command?: unknown
			constructor(
				public readonly label: string,
				public readonly collapsibleState: number,
			) {}
		},
		commands: {
			executeCommand: vi.fn(),
		},
		workspace: {
			findFiles: vi.fn(),
			workspaceFolders: [],
		},
	}
})

describe("htmlAppsExplorer", () => {
	beforeEach(() => {
		vi.clearAllMocks()
	})

	it("labels an app by basename without the html suffix", () => {
		expect(htmlAppLabel("/ws/apps/dashboard.html")).toBe("dashboard")
		expect(htmlAppLabel("/ws/apps/.html")).toBe(".html")
	})

	it("sorts html files by path so the explorer list is stable", () => {
		const uris = [
			vscode.Uri.file("/ws/z.html"),
			vscode.Uri.file("/ws/a.html"),
			vscode.Uri.file("/ws/m.html"),
		]
		expect(sortHtmlAppUris(uris).map((uri) => uri.fsPath)).toEqual([
			"/ws/a.html",
			"/ws/m.html",
			"/ws/z.html",
		])
	})

	it("lists every workspace html file as an app", async () => {
		const findFiles = vi
			.fn()
			.mockResolvedValueOnce([vscode.Uri.file("/ws/b.html"), vscode.Uri.file("/ws/a.html")])
		const uris = await findHtmlAppUris([{ uri: vscode.Uri.file("/ws") }], findFiles)
		expect(findFiles).toHaveBeenCalledTimes(1)
		expect(findFiles.mock.calls[0]![0]).toMatchObject({
			base: expect.anything(),
			pattern: "**/*.html",
		})
		expect(uris.map((uri) => uri.fsPath)).toEqual(["/ws/a.html", "/ws/b.html"])
	})

	it("opens the html file in the editor via Simple Browser", async () => {
		const executeCommand = vi.fn().mockResolvedValue(undefined)
		const uri = vscode.Uri.file("/ws/app.html")
		await openHtmlAppInEditor(uri, executeCommand as typeof vscode.commands.executeCommand)
		expect(executeCommand).toHaveBeenCalledWith("simpleBrowser.api.open", "file:///ws/app.html", {
			viewColumn: vscode.ViewColumn.Active,
			preserveFocus: false,
		})
	})

	it("falls back to simpleBrowser.show when the api command is missing", async () => {
		const executeCommand = vi.fn().mockRejectedValueOnce(new Error("command not found")).mockResolvedValueOnce(
			undefined,
		)
		await openHtmlAppInEditor("/ws/app.html", executeCommand as typeof vscode.commands.executeCommand)
		expect(executeCommand).toHaveBeenNthCalledWith(2, "simpleBrowser.show", "file:///ws/app.html")
	})

	it("opens an editor webview when Simple Browser is unavailable", async () => {
		const executeCommand = vi.fn().mockRejectedValue(new Error("command not found"))
		const openPanel = vi.fn().mockResolvedValue(undefined)
		await openHtmlAppInEditor("/ws/app.html", executeCommand as typeof vscode.commands.executeCommand, openPanel)
		expect(openPanel).toHaveBeenCalledWith(vscode.Uri.file("/ws/app.html"))
	})

	it("rewrites relative html resources onto the webview origin", () => {
		const html = `<link href="./app.css"><img src="icon.png"><script src="https://cdn.example/x.js">`
		const rewritten = rewriteHtmlAppResources(html, vscode.Uri.file("/ws"), {
			asWebviewUri: (uri) => vscode.Uri.file(`/webview${uri.fsPath}`),
		})
		expect(rewritten).toContain('href="file:///webview/ws/./app.css"')
		expect(rewritten).toContain('src="file:///webview/ws/icon.png"')
		expect(rewritten).toContain('src="https://cdn.example/x.js"')
	})

	it("wires each tree item click to the open-html-app command", async () => {
		const provider = new HtmlAppsProvider(
			() => [{ uri: vscode.Uri.file("/ws"), name: "ws", index: 0 }],
			vi.fn().mockResolvedValue([vscode.Uri.file("/ws/panel.html")]),
		)
		const children = await provider.getChildren()
		expect(children).toHaveLength(1)
		const item = provider.getTreeItem(children[0]!)
		expect(item.label).toBe("panel")
		expect(item.command).toEqual({
			command: OPEN_HTML_APP_COMMAND,
			title: "Open HTML App",
			arguments: [children[0]],
		})
		provider.dispose()
	})
})
