import * as vscode from "vscode"

import { CloudService } from "@roo-code/cloud"

import { ClineProvider } from "../core/webview/ClineProvider"
import { Package } from "../shared/package"

export const handleUri = async (uri: vscode.Uri) => {
	const path = uri.path
	const query = new URLSearchParams(uri.query.replace(/\+/g, "%2B"))

	// kilocode_change start: switch an existing left-rail conversation by id.
	// Self-wake must not OCR-click the folder name (that starts a new chat).
	if (path === "/selectConversation" || path === "/conversation") {
		const id = query.get("id") ?? query.get("taskId") ?? query.get("conversationId") ?? ""
		await vscode.commands.executeCommand(`${Package.name}.selectConversation`, id)
		return
	}

	// Open the sidebar first; the send command intentionally refuses to consume
	// a wake payload while its webview is not visible.
	if (path === "/sendConversationMessage" || path === "/sendMessage") {
		const id = query.get("id") ?? query.get("taskId") ?? query.get("conversationId") ?? ""
		// file= is a payload path for sendConversationMessage to read. A missing
		// file must not become chat text; readSendPayload already returns "".
		const text = query.get("text") ?? query.get("message") ?? query.get("file") ?? query.get("path") ?? ""
		await vscode.commands.executeCommand(`${Package.name}.SidebarProvider.focus`)
		await ClineProvider.getInstance()
		await vscode.commands.executeCommand(`${Package.name}.sendConversationMessage`, id, text)
		return
	}

	// kilocode_change start: same as clicking data-testid="parallel-rail-folder-name".
	if (path === "/newConversation" || path === "/newChat") {
		const folder = query.get("folder") ?? query.get("folderPath") ?? query.get("path") ?? query.get("name") ?? ""
		await vscode.commands.executeCommand(`${Package.name}.newConversation`, folder)
		return
	}

	// kilocode_change start: create a parallel workspace then spawn an independent sibling.
	if (path === "/createWorkspace" || path === "/newWorkspace") {
		const name = query.get("name") ?? query.get("workspace") ?? query.get("workspaceName") ?? ""
		const folder = query.get("folder") ?? query.get("folderPath") ?? query.get("path") ?? query.get("cwd") ?? ""
		await vscode.commands.executeCommand(`${Package.name}.createWorkspace`, name, folder)
		return
	}

	// kilocode_change start: Handle /kilocode/chat path specially - it needs to open the extension first
	// before we can get a provider instance
	if (path === "/kilocode/chat") {
		// Focus the sidebar first to open the Kilo Code extension
		await vscode.commands.executeCommand(`${Package.name}.SidebarProvider.focus`)
		// Use getInstance() which waits for the provider to become visible after focusing
		const provider = await ClineProvider.getInstance()
		if (!provider) {
			return
		}
		// Open a fresh chat (same as clicking the + button)
		await provider.removeClineFromStack()
		await provider.refreshWorkspace()
		await provider.postMessageToWebview({ type: "action", action: "chatButtonClicked" })
		await provider.postMessageToWebview({ type: "action", action: "focusInput" })
		return
	}
	// kilocode_change end

	const visibleProvider = ClineProvider.getVisibleInstance()

	if (!visibleProvider) {
		return
	}

	switch (path) {
		// kilocode_change start
		case "/glama": {
			const code = query.get("code")
			if (code) {
				await visibleProvider.handleGlamaCallback(code)
			}
			break
		}
		// kilocode_change end
		case "/openrouter": {
			const code = query.get("code")
			if (code) {
				await visibleProvider.handleOpenRouterCallback(code)
			}
			break
		}
		case "/kilocode": {
			const token = query.get("token")
			if (token) {
				await visibleProvider.handleKiloCodeCallback(token)
			}
			break
		}
		// kilocode_change start
		case "/kilocode/profile": {
			// Focus the sidebar first so users can see the profile
			await vscode.commands.executeCommand(`${Package.name}.SidebarProvider.focus`)
			await visibleProvider.postMessageToWebview({
				type: "action",
				action: "profileButtonClicked",
			})
			await visibleProvider.postMessageToWebview({
				type: "updateProfileData",
			})
			break
		}
		case "/kilocode/fork": {
			const id = query.get("id")
			if (id) {
				// Focus the sidebar first so users can see the fork
				await vscode.commands.executeCommand(`${Package.name}.SidebarProvider.focus`)
				await visibleProvider.postMessageToWebview({
					type: "invoke",
					invoke: "setChatBoxMessage",
					text: `/session fork ${id}`,
				})
				await visibleProvider.postMessageToWebview({
					type: "action",
					action: "focusInput",
				})
			}
			break
		}
		// kilocode_change end
		case "/requesty": {
			const code = query.get("code")
			const baseUrl = query.get("baseUrl")
			if (code) {
				await visibleProvider.handleRequestyCallback(code, baseUrl)
			}
			break
		}
		case "/auth/clerk/callback": {
			const code = query.get("code")
			const state = query.get("state")
			const organizationId = query.get("organizationId")
			const providerModel = query.get("provider_model")

			await CloudService.instance.handleAuthCallback(
				code,
				state,
				organizationId === "null" ? null : organizationId,
				providerModel,
			)
			break
		}
		default:
			break
	}
}
