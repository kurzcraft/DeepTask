import * as path from "path"
import * as vscode from "vscode"

export const OPEN_HTML_APP_COMMAND = "deeptask.openHtmlApp"

const HTML_APP_EXCLUDE = "{**/node_modules/**,**/.git/**,**/dist/**,**/out/**,**/build/**,**/EXTRA/output/**}"

export type HtmlAppItem = {
	path: string
	name: string
	folderPath: string
}

export type HtmlAppsPoster = (message: { type: "htmlAppsUpdated"; htmlApps: HtmlAppItem[] }) => Thenable<boolean> | Promise<void> | void

export function htmlAppLabel(filePath: string): string {
	return path.basename(filePath)
}

export function htmlAppFolderPath(filePath: string, folders: readonly { uri: { fsPath: string } }[]): string {
	const posix = filePath.replace(/\\/g, "/")
	let best = ""
	for (const folder of folders) {
		const root = folder.uri.fsPath.replace(/\\/g, "/").replace(/\/+$/, "")
		if (!root) {
			continue
		}
		if (posix === root || posix.startsWith(`${root}/`)) {
			if (root.length > best.length) {
				best = folder.uri.fsPath
			}
		}
	}
	return best
}

export function toHtmlAppItems(
	uris: readonly { fsPath: string }[],
	folders: readonly { uri: { fsPath: string } }[] = [],
): HtmlAppItem[] {
	return sortHtmlAppUris(uris).map((uri) => ({
		path: uri.fsPath,
		name: htmlAppLabel(uri.fsPath),
		folderPath: htmlAppFolderPath(uri.fsPath, folders),
	}))
}

export function sortHtmlAppUris<T extends { fsPath: string }>(uris: readonly T[]): T[] {
	return [...uris].sort((a, b) => a.fsPath.localeCompare(b.fsPath))
}

export async function findHtmlAppUris(
	folders: readonly { uri: vscode.Uri }[],
	findFiles: typeof vscode.workspace.findFiles = vscode.workspace.findFiles.bind(vscode.workspace),
): Promise<vscode.Uri[]> {
	const found: vscode.Uri[] = []
	for (const folder of folders) {
		const matches = await findFiles(new vscode.RelativePattern(folder.uri, "**/*.html"), HTML_APP_EXCLUDE)
		found.push(...matches)
	}
	return sortHtmlAppUris(found)
}

export async function listHtmlApps(
	folders: readonly { uri: vscode.Uri }[],
	findFiles: typeof vscode.workspace.findFiles = vscode.workspace.findFiles.bind(vscode.workspace),
): Promise<HtmlAppItem[]> {
	return toHtmlAppItems(await findHtmlAppUris(folders, findFiles), folders)
}

const openHtmlAppPanels = new Map<string, vscode.WebviewPanel>()

export function htmlAppPanelKey(uri: vscode.Uri): string {
	return uri.fsPath
}

export async function openHtmlAppInEditor(
	target: vscode.Uri | string,
	executeCommand: typeof vscode.commands.executeCommand = vscode.commands.executeCommand.bind(vscode.commands),
	openPanel: (uri: vscode.Uri) => Promise<void> = openHtmlAppWebview,
): Promise<void> {
	const uri = typeof target === "string" ? vscode.Uri.file(target) : target
	const url = uri.with({ scheme: "file" }).toString()
	try {
		await executeCommand("simpleBrowser.api.open", url, {
			viewColumn: vscode.ViewColumn.Active,
			preserveFocus: false,
		})
		return
	} catch {
		try {
			await executeCommand("simpleBrowser.show", url)
			return
		} catch {
			await openPanel(uri)
		}
	}
}

export async function openHtmlAppWebview(
	uri: vscode.Uri,
	createWebviewPanel: typeof vscode.window.createWebviewPanel = vscode.window.createWebviewPanel.bind(
		vscode.window,
	),
	readFile: (file: vscode.Uri) => Thenable<Uint8Array> = vscode.workspace.fs.readFile.bind(vscode.workspace.fs),
): Promise<void> {
	const key = htmlAppPanelKey(uri)
	const existing = openHtmlAppPanels.get(key)
	if (existing) {
		existing.reveal(vscode.ViewColumn.Active, false)
		return
	}
	const panel = createWebviewPanel(
		"deeptask.htmlApp",
		htmlAppLabel(uri.fsPath),
		{ viewColumn: vscode.ViewColumn.Active, preserveFocus: false },
		{
			enableScripts: true,
			retainContextWhenHidden: true,
			localResourceRoots: [vscode.Uri.file(path.dirname(uri.fsPath))],
		},
	)
	openHtmlAppPanels.set(key, panel)
	panel.onDidDispose(() => openHtmlAppPanels.delete(key))
	const bytes = await readFile(uri)
	const html = Buffer.from(bytes).toString("utf8")
	const dir = vscode.Uri.file(path.dirname(uri.fsPath))
	panel.webview.html = rewriteHtmlAppResources(html, dir, panel.webview)
}

export function rewriteHtmlAppResources(
	html: string,
	dir: vscode.Uri,
	webview: { asWebviewUri: (uri: vscode.Uri) => vscode.Uri },
): string {
	return html.replace(
		/(src|href)=["'](?!https?:|data:|vscode-webview:|#)([^"']+)["']/gi,
		(_match, attr: string, resource: string) => {
			const resolved = vscode.Uri.joinPath(dir, resource)
			return `${attr}="${webview.asWebviewUri(resolved).toString()}"`
		},
	)
}

export function registerHtmlAppsExplorer(
	context: vscode.ExtensionContext,
	post?: HtmlAppsPoster,
	getFolders: () => readonly vscode.WorkspaceFolder[] | undefined = () => vscode.workspace.workspaceFolders,
	findFiles: typeof vscode.workspace.findFiles = vscode.workspace.findFiles.bind(vscode.workspace),
): { refresh: () => Promise<HtmlAppItem[]> } {
	const watcher = vscode.workspace.createFileSystemWatcher("**/*.html")
	const refresh = async () => {
		const htmlApps = await listHtmlApps(getFolders() ?? [], findFiles)
		await post?.({ type: "htmlAppsUpdated", htmlApps })
		return htmlApps
	}
	context.subscriptions.push(
		watcher,
		watcher.onDidCreate(() => void refresh()),
		watcher.onDidDelete(() => void refresh()),
		watcher.onDidChange(() => void refresh()),
		vscode.workspace.onDidChangeWorkspaceFolders(() => void refresh()),
		vscode.commands.registerCommand(OPEN_HTML_APP_COMMAND, (target: vscode.Uri | string) =>
			openHtmlAppInEditor(target),
		),
	)
	void refresh()
	return { refresh }
}
