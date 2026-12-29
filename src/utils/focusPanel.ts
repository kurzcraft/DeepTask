import * as vscode from "vscode"
import { Package } from "../shared/package"
import { ClineProvider } from "../core/webview/ClineProvider"

/**
 * Focus the active panel (either tab or sidebar)
 * @param tabPanel - The tab panel reference
 * @param sidebarPanel - The sidebar panel reference
 * @returns Promise that resolves when focus is complete
 */
export async function focusPanel(
	tabPanel: vscode.WebviewPanel | undefined,
	sidebarPanel: vscode.WebviewView | undefined,
): Promise<void> {
	const panel = tabPanel || sidebarPanel

	if (tabPanel && panel === tabPanel) {
		if (!tabPanel.active) {
			tabPanel.reveal(vscode.ViewColumn.Active, false)
		}
		return
	}
	if (sidebarPanel) {
		// show() reveals a hidden webview. workbench.view.extension.* toggles
		// an already-visible activity-bar container closed.
		sidebarPanel.show(false)
		return
	}
	await vscode.commands.executeCommand(`workbench.view.extension.${Package.name}-ActivityBar`)
}
