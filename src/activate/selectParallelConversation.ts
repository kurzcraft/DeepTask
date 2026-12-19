// kilocode_change - new file
import * as vscode from "vscode"
import * as fs from "fs/promises"

import { ClineProvider } from "../core/webview/ClineProvider"

function stripCvPrefix(id: string): string {
	const raw = id.trim()
	return raw.startsWith("cv:") ? raw.slice(3) : raw
}

function stripSlash(value: string): string {
	return value.replace(/[\\/]+$/, "")
}

function folderMatchesCwd(folderPath: string | undefined, cwd: string | undefined): boolean {
	const folder = stripSlash(folderPath ?? "")
	const root = stripSlash(cwd ?? "")
	if (!folder || !root) {
		return false
	}
	return root === folder || root.startsWith(`${folder}/`) || root.startsWith(`${folder}\\`)
}

/**
 * Same payload as clicking data-testid="parallel-rail-conversation".
 * Empty siblings (no sessionId) must go through parallel.selectConversation so
 * the start page is shown; setActiveConversation alone leaves the previous chat.
 */
export async function selectParallelConversation(
	provider: ClineProvider,
	conversationId: string,
): Promise<string | undefined> {
	const id = stripCvPrefix(conversationId)
	if (!id) {
		return undefined
	}
	const manager = provider.parallelManager
	const target = (await manager.getConversation(id)) ?? manager.conversationForSession(id)
	const { webviewMessageHandler } = await import("../core/webview/webviewMessageHandler")
	if (target) {
		await webviewMessageHandler(provider, {
			type: "parallel.selectConversation",
			text: target.id,
		})
		return target.id
	}
	await provider.showTaskWithId(id)
	return id
}

/**
 * Select the rail row, then send. Empty siblings use newTask so the pending
 * conversation binds the first message. Never clipboard-paste into the focused
 * webview — that hits another live folder in the same window.
 */
export async function sendParallelConversationMessage(
	provider: ClineProvider,
	conversationId: string,
	text: string,
): Promise<void> {
	const selectedId = await selectParallelConversation(provider, conversationId)
	const trimmed = text.trim()
	if (!trimmed) {
		return
	}
	const manager = provider.parallelManager
	const target = selectedId
		? ((await manager.getConversation(selectedId)) ?? manager.conversationForSession(selectedId))
		: undefined
	const { webviewMessageHandler } = await import("../core/webview/webviewMessageHandler")
	if (target && !target.sessionId) {
		await webviewMessageHandler(provider, { type: "newTask", text: trimmed })
		return
	}
	if (target?.sessionId) {
		await manager.setActiveConversation(target.id)
		await provider.focusTask(target.sessionId)
		const delivered = await manager.sendUserMessage(target.sessionId, trimmed)
		if (!delivered) {
			// Resume and inject as one transaction. Sending again after the resumed
			// loop starts would immediately interrupt that loop and park the prompt.
			await webviewMessageHandler(provider, {
				type: "parallelSession.resume",
				text: target.sessionId,
				continuationText: trimmed,
			})
		}
		return
	}
	await provider.postMessageToWebview({
		type: "invoke",
		invoke: "sendMessage",
		text: trimmed,
	})
}

export async function readSendPayload(textOrPath: string): Promise<string> {
	const raw = textOrPath.trim()
	if (!raw) {
		return ""
	}
	if (raw.startsWith("/") || raw.startsWith("file:")) {
		const filePath = raw.startsWith("file:") ? vscode.Uri.parse(raw).fsPath : raw
		try {
			const stat = await fs.stat(filePath)
			if (stat.isFile()) {
				return (await fs.readFile(filePath, "utf8")).trim()
			}
		} catch {
			// Fall through: treat the argument as the message body.
		}
	}
	return raw
}

export async function resolveProviderForConversation(
	conversationId: string,
	fallback?: ClineProvider,
): Promise<ClineProvider | undefined> {
	const id = stripCvPrefix(conversationId)
	const instances = ClineProvider.getActiveInstances()
	const matches: { provider: ClineProvider; folderPath?: string }[] = []
	for (const provider of instances) {
		const manager = provider.parallelManager
		const conv = (await manager.getConversation(id)) ?? manager.conversationForSession(id)
		if (conv) {
			matches.push({ provider, folderPath: conv.folderPath ?? conv.workspacePath })
		}
	}
	if (matches.length === 1) {
		return matches[0]!.provider
	}
	const byFolder = matches.find(({ provider, folderPath }) => folderMatchesCwd(folderPath, provider.cwd))
	if (byFolder) {
		return byFolder.provider
	}
	const visible = matches.find(({ provider }) => provider.isViewVisible)
	return visible?.provider ?? fallback ?? ClineProvider.getVisibleInstance()
}
