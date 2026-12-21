import * as path from "path"
import * as vscode from "vscode"

export const HTML_APPS_VIEW_ID = "deeptask.htmlApps"
export const OPEN_HTML_APP_COMMAND = "deeptask.openHtmlApp"

const HTML_APP_EXCLUDE = "{**/node_modules/**,**/.git/**,**/dist/**,**/out/**,**/build/**,**/EXTRA/output/**}"

export function htmlAppLabel(filePath: string): string {
	return path.basename(filePath, path.extname(filePath)) || path.basename(filePath)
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

export class HtmlAppsProvider implements vscode.TreeDataProvider<vscode.Uri> {
	private readonly onDidChangeTreeDataEmitter = new vscode.EventEmitter<vscode.Uri | undefined>()
	readonly onDidChangeTreeData = this.onDidChangeTreeDataEmitter.event

	constructor(
		private readonly getFolders: () => readonly vscode.WorkspaceFolder[] | undefined = () =>
			vscode.workspace.workspaceFolders,
		private readonly findFiles: typeof vscode.workspace.findFiles = vscode.workspace.findFiles.bind(
			vscode.workspace,
		),
	) {}

	refresh(): void {
		this.onDidChangeTreeDataEmitter.fire(undefined)
	}

	getTreeItem(element: vscode.Uri): vscode.TreeItem {
		const item = new vscode.TreeItem(htmlAppLabel(element.fsPath), vscode.TreeItemCollapsibleState.None)
		item.resourceUri = element
		item.tooltip = element.fsPath
		item.contextValue = "htmlApp"
		item.iconPath = new vscode.ThemeIcon("globe")
		item.command = {
			command: OPEN_HTML_APP_COMMAND,
			title: "Open HTML App",
			arguments: [element],
		}
		return item
	}

	async getChildren(element?: vscode.Uri): Promise<vscode.Uri[]> {
		if (element) {
			return []
		}
		return findHtmlAppUris(this.getFolders() ?? [], this.findFiles)
	}

	dispose(): void {
		this.onDidChangeTreeDataEmitter.dispose()
	}
}

export function registerHtmlAppsExplorer(context: vscode.ExtensionContext): HtmlAppsProvider {
	const provider = new HtmlAppsProvider()
	const tree = vscode.window.createTreeView(HTML_APPS_VIEW_ID, {
		treeDataProvider: provider,
		showCollapseAll: false,
	})
	const watcher = vscode.workspace.createFileSystemWatcher("**/*.html")
	const refresh = () => provider.refresh()
	context.subscriptions.push(
		provider,
		tree,
		watcher,
		watcher.onDidCreate(refresh),
		watcher.onDidDelete(refresh),
		watcher.onDidChange(refresh),
		vscode.workspace.onDidChangeWorkspaceFolders(refresh),
		vscode.commands.registerCommand(OPEN_HTML_APP_COMMAND, (target: vscode.Uri | string) =>
			openHtmlAppInEditor(target),
		),
	)
	return provider
}
