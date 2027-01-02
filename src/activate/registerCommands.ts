import * as vscode from "vscode"
import delay from "delay"

import type { CommandId } from "@roo-code/types"
import { TelemetryService } from "@roo-code/telemetry"

import { getCommand } from "../utils/commands"
import { ClineProvider } from "../core/webview/ClineProvider"
import { exportSettings } from "../core/config/importExport" // kilocode_change
import { ContextProxy } from "../core/config/ContextProxy"
import { focusPanel } from "../utils/focusPanel"
import { widenDeeptaskChatPanel } from "./widenChatPanel" // kilocode_change

import { registerHumanRelayCallback, unregisterHumanRelayCallback, handleHumanRelayResponse } from "./humanRelay"
import { handleNewTask } from "./handleTask"
import { CodeIndexManager } from "../services/code-index/manager"
import { importSettingsWithFeedback } from "../core/config/importExport"
import { MdmService } from "../services/mdm/MdmService"
import { t } from "../i18n"
import { getAppUrl } from "@roo-code/types" // kilocode_change
import { generateTerminalCommand } from "../utils/terminalCommandGenerator" // kilocode_change
import { AgentManagerProvider } from "../core/kilocode/agent-manager/AgentManagerProvider" // kilocode_change
import { resolveOrRegisterRailFolderPath } from "./resolveRailFolder" // kilocode_change: live left-rail folder click
import {
	consumeDefaultSendPayload,
	readSendPayload,
	resolveProviderForConversation,
	selectParallelConversation,
	selectSendPayloadForAck,
	sendParallelConversationMessage,
	sendPayloadAndAck,
} from "./selectParallelConversation" // kilocode_change: empty sibling start page

function looksLikeConversationId(value: string): boolean {
	const raw = value.trim()
	if (!raw || raw.includes("\n") || raw.length > 80) {
		return false
	}
	if (raw.startsWith("cv:")) {
		return true
	}
	return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(raw)
}

async function conversationIdFromArgOrClipboard(conversationId?: string): Promise<string> {
	const fromArg = typeof conversationId === "string" ? conversationId.trim() : ""
	if (looksLikeConversationId(fromArg)) {
		return fromArg
	}
	const fromClipboard = (await vscode.env.clipboard.readText()).trim()
	return looksLikeConversationId(fromClipboard) ? fromClipboard : ""
}

/**
 * Helper to get the visible ClineProvider instance or log if not found.
 */
async function waitForVisibleSidebarProvider(
	outputChannel: vscode.OutputChannel,
	timeoutMs = 8000,
): Promise<ClineProvider | undefined> {
	const started = Date.now()
	while (Date.now() - started < timeoutMs) {
		const visibleProvider = ClineProvider.getVisibleInstance()
		if (visibleProvider) {
			return visibleProvider
		}
		await delay(50)
	}
	return getVisibleProviderOrLog(outputChannel)
}

export function getVisibleProviderOrLog(outputChannel: vscode.OutputChannel): ClineProvider | undefined {
	const visibleProvider = ClineProvider.getVisibleInstance()
	if (!visibleProvider) {
		outputChannel.appendLine("Cannot find any visible Kilo Code instances.")
		return undefined
	}
	return visibleProvider
}

// Store panel references in both modes
let sidebarPanel: vscode.WebviewView | undefined = undefined
let tabPanel: vscode.WebviewPanel | undefined = undefined

/**
 * Get the currently active panel
 * @returns WebviewPanel或WebviewView
 */
export function getPanel(): vscode.WebviewPanel | vscode.WebviewView | undefined {
	return tabPanel || sidebarPanel
}

/**
 * Set panel references
 */
export function setPanel(
	newPanel: vscode.WebviewPanel | vscode.WebviewView | undefined,
	type: "sidebar" | "tab",
): void {
	if (type === "sidebar") {
		sidebarPanel = newPanel as vscode.WebviewView
		tabPanel = undefined
	} else {
		tabPanel = newPanel as vscode.WebviewPanel
		sidebarPanel = undefined
	}
}

export type RegisterCommandOptions = {
	context: vscode.ExtensionContext
	outputChannel: vscode.OutputChannel
	provider: ClineProvider
}

// kilocode_change start - Agent Manager provider
let agentManagerProvider: AgentManagerProvider | undefined

const registerAgentManager = (options: RegisterCommandOptions) => {
	const { context, outputChannel, provider } = options

	agentManagerProvider = new AgentManagerProvider(context, outputChannel, provider)
	context.subscriptions.push(agentManagerProvider)
}
// kilocode_change end

export const registerCommands = (options: RegisterCommandOptions) => {
	const { context, outputChannel } = options

	// kilocode_change start
	registerAgentManager(options)
	// kilocode_change end

	for (const [id, callback] of Object.entries(getCommandsMap(options))) {
		const command = getCommand(id as CommandId)
		context.subscriptions.push(vscode.commands.registerCommand(command, callback))
	}
}

const getCommandsMap = ({ context, outputChannel }: RegisterCommandOptions): Record<CommandId, any> => ({
	activationCompleted: () => {},
	// kilocode_change start
	agentManagerOpen: () => {
		agentManagerProvider?.openPanel()
	},
	// kilocode_change end
	cloudButtonClicked: () => {
		const visibleProvider = getVisibleProviderOrLog(outputChannel)

		if (!visibleProvider) {
			return
		}

		TelemetryService.instance.captureTitleButtonClicked("cloud")

		visibleProvider.postMessageToWebview({ type: "action", action: "cloudButtonClicked" })
	},
	plusButtonClicked: async () => {
		const visibleProvider = getVisibleProviderOrLog(outputChannel)

		if (!visibleProvider) {
			return
		}

		TelemetryService.instance.captureTitleButtonClicked("plus")

		await visibleProvider.removeClineFromStack()
		await visibleProvider.refreshWorkspace()
		await visibleProvider.postMessageToWebview({ type: "action", action: "chatButtonClicked" })
		// Send focusInput action immediately after chatButtonClicked
		// This ensures the focus happens after the view has switched
		await visibleProvider.postMessageToWebview({ type: "action", action: "focusInput" })
	},
	popoutButtonClicked: () => {
		TelemetryService.instance.captureTitleButtonClicked("popout")

		return openClineInNewTab({ context, outputChannel })
	},
	open: () => openClineInNewTab({ context, outputChannel }), // kilocode_change
	openInNewTab: () => openClineInNewTab({ context, outputChannel }),
	settingsButtonClicked: () => {
		const visibleProvider = getVisibleProviderOrLog(outputChannel)

		if (!visibleProvider) {
			return
		}

		TelemetryService.instance.captureTitleButtonClicked("settings")

		visibleProvider.postMessageToWebview({ type: "action", action: "settingsButtonClicked" })
		// Also explicitly post the visibility message to trigger scroll reliably
		visibleProvider.postMessageToWebview({ type: "action", action: "didBecomeVisible" })
	},
	historyButtonClicked: () => {
		const visibleProvider = getVisibleProviderOrLog(outputChannel)

		if (!visibleProvider) {
			return
		}

		TelemetryService.instance.captureTitleButtonClicked("history")

		visibleProvider.postMessageToWebview({ type: "action", action: "historyButtonClicked" })
	},
	// kilocode_change begin
	promptsButtonClicked: () => {
		const visibleProvider = getVisibleProviderOrLog(outputChannel)

		if (!visibleProvider) {
			return
		}

		TelemetryService.instance.captureTitleButtonClicked("prompts")

		visibleProvider.postMessageToWebview({ type: "action", action: "promptsButtonClicked" })
	},
	profileButtonClicked: () => {
		const visibleProvider = getVisibleProviderOrLog(outputChannel)

		if (!visibleProvider) {
			return
		}

		visibleProvider.postMessageToWebview({ type: "action", action: "profileButtonClicked" })
	},
	helpButtonClicked: () => {
		vscode.env.openExternal(vscode.Uri.parse(getAppUrl()))
	},
	// kilocode_change end
	marketplaceButtonClicked: () => {
		const visibleProvider = getVisibleProviderOrLog(outputChannel)
		if (!visibleProvider) return
		visibleProvider.postMessageToWebview({ type: "action", action: "marketplaceButtonClicked" })
	},
	showHumanRelayDialog: (params: { requestId: string; promptText: string }) => {
		const panel = getPanel()

		if (panel) {
			panel?.webview.postMessage({
				type: "showHumanRelayDialog",
				requestId: params.requestId,
				promptText: params.promptText,
			})
		}
	},
	registerHumanRelayCallback: registerHumanRelayCallback,
	unregisterHumanRelayCallback: unregisterHumanRelayCallback,
	handleHumanRelayResponse: handleHumanRelayResponse,
	newTask: handleNewTask,
	setCustomStoragePath: async () => {
		const { promptForCustomStoragePath } = await import("../utils/storage")
		await promptForCustomStoragePath()
	},
	importSettings: async (filePath?: string) => {
		const visibleProvider = getVisibleProviderOrLog(outputChannel)
		if (!visibleProvider) {
			return
		}

		await importSettingsWithFeedback(
			{
				providerSettingsManager: visibleProvider.providerSettingsManager,
				contextProxy: visibleProvider.contextProxy,
				customModesManager: visibleProvider.customModesManager,
				provider: visibleProvider,
			},
			filePath,
		)
	},
	focusPanel: async () => {
		try {
			await focusPanel(tabPanel, sidebarPanel)
		} catch (error) {
			outputChannel.appendLine(`Error focusing panel: ${error}`)
		}
	},
	// kilocode_change start: manual panel widening command
	widenChatPanel: async () => {
		try {
			await widenDeeptaskChatPanel()
		} catch (error) {
			outputChannel.appendLine(`Error widening chat panel: ${error}`)
		}
	},
	// kilocode_change end
	acceptInput: () => {
		const visibleProvider = getVisibleProviderOrLog(outputChannel)

		if (!visibleProvider) {
			return
		}

		visibleProvider.postMessageToWebview({ type: "acceptInput" })
	}, // kilocode_change begin
	focusChatInput: async () => {
		try {
			// Focus this extension's sidebar. A hardcoded kilo-code view id
			// steals the activity bar when both extensions are installed and
			// leaves deeptask.SidebarProvider hidden in an otherwise active container.
			await vscode.commands.executeCommand(`${ClineProvider.sideBarId}.focus`)
			await delay(100)

			let visibleProvider = getVisibleProviderOrLog(outputChannel)

			if (!visibleProvider) {
				// If still no visible provider, try opening in a new tab
				const tabProvider = await openClineInNewTab({ context, outputChannel })
				await delay(100)
				visibleProvider = tabProvider
			}

			visibleProvider?.postMessageToWebview({
				type: "action",
				action: "focusChatInput",
			})
		} catch (error) {
			outputChannel.appendLine(`Error in focusChatInput: ${error}`)
		}
	},
	selectConversation: async (conversationId?: string) => {
		try {
			const raw = await conversationIdFromArgOrClipboard(conversationId)
			if (!raw) {
				outputChannel.appendLine("selectConversation requires a conversation or task id")
				return
			}
			await vscode.commands.executeCommand(`${ClineProvider.sideBarId}.focus`)
			const visibleProvider = await waitForVisibleSidebarProvider(outputChannel)
			if (!visibleProvider) {
				outputChannel.appendLine("selectConversation: sidebar webview not visible")
				return
			}
			const provider = await resolveProviderForConversation(raw)
			if (!provider) {
				outputChannel.appendLine(`selectConversation: conversation not found: ${raw}`)
				return
			}
			// Same payload as clicking data-testid="parallel-rail-conversation".
			await selectParallelConversation(provider, raw)
			provider.postMessageToWebview({
				type: "action",
				action: "focusChatInput",
			})
		} catch (error) {
			outputChannel.appendLine(`Error in selectConversation: ${error}`)
		}
	},
	sendConversationMessage: async (conversationId?: string, textOrPath?: string) => {
		let ackPayload: Awaited<ReturnType<typeof readSendPayload>> | undefined
		try {
			const argId = typeof conversationId === "string" ? conversationId.trim() : ""
			const argPayload = await readSendPayload(typeof textOrPath === "string" ? textOrPath : "")
			const firstAsPayload = looksLikeConversationId(argId) ? { text: "" } : await readSendPayload(argId)
			await vscode.commands.executeCommand(`${ClineProvider.sideBarId}.focus`)
			const visibleProvider = await waitForVisibleSidebarProvider(outputChannel, 8000)
			if (!visibleProvider) {
				outputChannel.appendLine("sendConversationMessage: sidebar webview not visible; leave payload file")
				return
			}
			const filePayload = await consumeDefaultSendPayload()
			const raw =
				argPayload.id ||
				firstAsPayload.id ||
				(looksLikeConversationId(argId) ? argId : "") ||
				filePayload.id ||
				""
			const text = argPayload.text || firstAsPayload.text || filePayload.text || ""
			ackPayload = selectSendPayloadForAck(argPayload, firstAsPayload, filePayload)
			if (!raw) {
				outputChannel.appendLine("sendConversationMessage requires a conversation or task id")
				return
			}
			if (!text.trim()) {
				outputChannel.appendLine("sendConversationMessage requires a message or file path")
				return
			}
			const provider = await resolveProviderForConversation(raw)
			if (!provider) {
				outputChannel.appendLine(`sendConversationMessage: conversation not found: ${raw}; leave payload file`)
				return
			}
			if (ackPayload?.token) {
				await sendPayloadAndAck(provider, raw, text, ackPayload, outputChannel)
			} else {
				await sendParallelConversationMessage(provider, raw, text)
			}
		} catch (error) {
			outputChannel.appendLine(`Error in sendConversationMessage: ${error}`)
			if (ackPayload?.token) {
				outputChannel.appendLine(
					`sendConversationMessage: payload token=${ackPayload.token} not acked after failure`,
				)
			}
		}
	},
	newConversation: async (folderHint?: string) => {
		try {
			await vscode.commands.executeCommand(`${ClineProvider.sideBarId}.focus`)
			await delay(100)
			let visibleProvider = getVisibleProviderOrLog(outputChannel)
			if (!visibleProvider) {
				const tabProvider = await openClineInNewTab({ context, outputChannel })
				await delay(100)
				visibleProvider = tabProvider
			}
			if (!visibleProvider) {
				return
			}
			const manager = visibleProvider.parallelManager
			if (!manager) {
				outputChannel.appendLine("newConversation: parallelManager unavailable")
				return
			}
			const folders = await manager.getFolders()
			const currentTask = visibleProvider.getCurrentTask()
			const currentBound = currentTask ? manager.conversationForSession(currentTask.taskId) : undefined
			const hint = typeof folderHint === "string" ? folderHint.trim() : ""
			const folderPath = await resolveOrRegisterRailFolderPath(
				folders,
				hint,
				{
					folderPath: currentBound?.folderPath,
					cwd: currentTask?.cwd ?? visibleProvider.cwd,
				},
				async (absPath) => {
					outputChannel.appendLine(`newConversation: register main folder ${absPath}`)
					return manager.registerMainFolder(absPath)
				},
			)
			if (!folderPath) {
				outputChannel.appendLine(
					hint
						? `newConversation: no live left-rail folder matches ${hint}`
						: "newConversation: no live left-rail folder (parallel-rail-folder-name)",
				)
				return
			}
			// Same payload as clicking data-testid="parallel-rail-folder-name".
			const { webviewMessageHandler } = await import("../core/webview/webviewMessageHandler")
			await webviewMessageHandler(visibleProvider, {
				type: "parallel.newConversation",
				values: { folderPath, workspacePath: folderPath },
			})
			visibleProvider.postMessageToWebview({
				type: "action",
				action: "focusChatInput",
			})
			const created = visibleProvider.pendingNewConversation
			if (!created?.id) {
				outputChannel.appendLine("newConversation: created sibling but pending id is missing")
				return
			}
			return { id: created.id, folderPath: created.folderPath, workspacePath: created.workspacePath }
		} catch (error) {
			outputChannel.appendLine(`Error in newConversation: ${error}`)
			return
		}
	},
	createWorkspace: async (name?: string, folderHint?: string) => {
		try {
			const workspaceName = typeof name === "string" ? name.trim() : ""
			if (!workspaceName) {
				outputChannel.appendLine("createWorkspace: name is required")
				return
			}
			await vscode.commands.executeCommand(`${ClineProvider.sideBarId}.focus`)
			await delay(100)
			let visibleProvider = getVisibleProviderOrLog(outputChannel)
			if (!visibleProvider) {
				const tabProvider = await openClineInNewTab({ context, outputChannel })
				await delay(100)
				visibleProvider = tabProvider
			}
			if (!visibleProvider) {
				return
			}
			const manager = visibleProvider.parallelManager
			if (!manager) {
				outputChannel.appendLine("createWorkspace: parallelManager unavailable")
				return
			}
			const folders = await manager.getFolders()
			const currentTask = visibleProvider.getCurrentTask()
			const currentBound = currentTask ? manager.conversationForSession(currentTask.taskId) : undefined
			const hint = typeof folderHint === "string" ? folderHint.trim() : ""
			const folderPath = await resolveOrRegisterRailFolderPath(
				folders,
				hint,
				{
					folderPath: currentBound?.folderPath,
					cwd: currentTask?.cwd ?? visibleProvider.cwd,
				},
				async (absPath) => {
					outputChannel.appendLine(`createWorkspace: register main folder ${absPath}`)
					return manager.registerMainFolder(absPath)
				},
			)
			if (!folderPath) {
				outputChannel.appendLine(
					hint
						? `createWorkspace: no live left-rail folder matches ${hint}`
						: "createWorkspace: no live left-rail folder (parallel-rail-folder-name)",
				)
				return
			}
			const { webviewMessageHandler } = await import("../core/webview/webviewMessageHandler")
			await webviewMessageHandler(visibleProvider, {
				type: "parallel.createWorkspace",
				text: workspaceName,
				values: { folderPath },
			})
			visibleProvider.postMessageToWebview({
				type: "action",
				action: "focusChatInput",
			})
			const created = visibleProvider.pendingNewConversation
			if (!created?.id) {
				outputChannel.appendLine("createWorkspace: created workspace but pending id is missing")
				return
			}
			return { id: created.id, folderPath: created.folderPath, workspacePath: created.workspacePath }
		} catch (error) {
			outputChannel.appendLine(`Error in createWorkspace: ${error}`)
			return
		}
	},
	generateTerminalCommand: async () => await generateTerminalCommand({ outputChannel, context }), // kilocode_change
	exportSettings: async () => {
		const visibleProvider = getVisibleProviderOrLog(outputChannel)
		if (!visibleProvider) return

		await exportSettings({
			providerSettingsManager: visibleProvider.providerSettingsManager,
			contextProxy: visibleProvider.contextProxy,
		})
	},
	// Handle external URI - used by JetBrains plugin to forward auth tokens
	handleExternalUri: async (uriString: string) => {
		const visibleProvider = getVisibleProviderOrLog(outputChannel)
		if (!visibleProvider) {
			return
		}

		try {
			// Parse the URI string and create a VSCode URI object
			const uri = vscode.Uri.parse(uriString)

			// Import and use the existing handleUri function
			const { handleUri } = await import("./handleUri")
			await handleUri(uri)

			outputChannel.appendLine(`Successfully handled external URI: ${uriString}`)
		} catch (error) {
			outputChannel.appendLine(`Error handling external URI: ${uriString}, error: ${error}`)
		}
	},
	// kilocode_change end
	toggleAutoApprove: async () => {
		const visibleProvider = getVisibleProviderOrLog(outputChannel)

		if (!visibleProvider) {
			return
		}

		visibleProvider.postMessageToWebview({
			type: "action",
			action: "toggleAutoApprove",
		})
	},
})

export const openClineInNewTab = async ({ context, outputChannel }: Omit<RegisterCommandOptions, "provider">) => {
	// (This example uses webviewProvider activation event which is necessary to
	// deserialize cached webview, but since we use retainContextWhenHidden, we
	// don't need to use that event).
	// https://github.com/microsoft/vscode-extension-samples/blob/main/webview-sample/src/extension.ts
	const contextProxy = await ContextProxy.getInstance(context)
	const codeIndexManager = CodeIndexManager.getInstance(context)

	// Get the existing MDM service instance to ensure consistent policy enforcement
	let mdmService: MdmService | undefined
	try {
		mdmService = MdmService.getInstance()
	} catch (error) {
		// MDM service not initialized, which is fine - extension can work without it
		mdmService = undefined
	}

	const tabProvider = new ClineProvider(context, outputChannel, "editor", contextProxy, mdmService)
	const lastCol = Math.max(...vscode.window.visibleTextEditors.map((editor) => editor.viewColumn || 0))

	// Check if there are any visible text editors, otherwise open a new group
	// to the right.
	const hasVisibleEditors = vscode.window.visibleTextEditors.length > 0

	if (!hasVisibleEditors) {
		await vscode.commands.executeCommand("workbench.action.newGroupRight")
	}

	const targetCol = hasVisibleEditors ? Math.max(lastCol + 1, 1) : vscode.ViewColumn.Two

	const newPanel = vscode.window.createWebviewPanel(ClineProvider.tabPanelId, "Kilo Code", targetCol, {
		enableScripts: true,
		retainContextWhenHidden: true,
		localResourceRoots: [context.extensionUri],
	})

	// Save as tab type panel.
	setPanel(newPanel, "tab")

	newPanel.iconPath = {
		light: vscode.Uri.joinPath(context.extensionUri, "assets", "icons", "deeptask.png"),
		dark: vscode.Uri.joinPath(context.extensionUri, "assets", "icons", "deeptask-dark.png"),
	}

	await tabProvider.resolveWebviewView(newPanel)

	// Add listener for visibility changes to notify webview
	newPanel.onDidChangeViewState(
		(e) => {
			const panel = e.webviewPanel
			if (panel.visible) {
				panel.webview.postMessage({ type: "action", action: "didBecomeVisible" }) // Use the same message type as in SettingsView.tsx
			}
		},
		null, // First null is for `thisArgs`
		context.subscriptions, // Register listener for disposal
	)

	// Handle panel closing events.
	newPanel.onDidDispose(
		() => {
			setPanel(undefined, "tab")
		},
		null,
		context.subscriptions, // Also register dispose listener
	)

	// Lock the editor group so clicking on files doesn't open them over the panel.
	await delay(100)
	await vscode.commands.executeCommand("workbench.action.lockEditorGroup")

	return tabProvider
}
