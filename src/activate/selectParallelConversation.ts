// kilocode_change - new file
import * as vscode from "vscode"
import * as fs from "fs/promises"
import * as os from "os"
import * as path from "path"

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
 * Empty siblings (no sessionId and no title) must go through
 * parallel.selectConversation so the start page is shown;
 * setActiveConversation alone leaves the previous chat.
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
 * Select the rail row, then send. Only a brand-new empty sibling (no sessionId
 * and no title) uses newTask so pendingNewConversation binds the first message.
 * A restored conversation that lost sessionId still has a title — send into it.
 * Never clipboard-paste into the focused webview — that hits another live
 * folder in the same window.
 */
function hasLiveWebviewAsk(task: { getPendingWebviewAskTs?: () => number | undefined } | undefined) {
	return typeof task?.getPendingWebviewAskTs === "function" && task.getPendingWebviewAskTs() !== undefined
}

export function isEmptySiblingConversation(target: { sessionId?: string; title?: string } | undefined): boolean {
	if (!target) {
		return false
	}
	if (target.sessionId) {
		return false
	}
	return !target.title?.trim()
}

export async function sendParallelConversationMessage(
	provider: ClineProvider,
	conversationId: string,
	text: string,
): Promise<void> {
	const trimmed = text.trim()
	if (!trimmed) {
		return
	}
	const manager = provider.parallelManager
	const target = (await manager.getConversation(conversationId)) ?? manager.conversationForSession(conversationId)
	if (isEmptySiblingConversation(target)) {
		await selectParallelConversation(provider, conversationId)
		const { webviewMessageHandler } = await import("../core/webview/webviewMessageHandler")
		await webviewMessageHandler(provider, { type: "newTask", text: trimmed })
		return
	}
	const sessionId = target?.sessionId || conversationId
	if (sessionId) {
		await provider.showTaskWithId(sessionId)
	}
	await provider.postMessageToWebview({
		type: "invoke",
		invoke: "sendMessage",
		text: trimmed,
	})
}

export type SendPayload = {
	id?: string
	text: string
	token?: string
	createdAt?: number
	trigger?: string
}

/** Auto-consume leftover wake files only while they are still a close-window edge. */
export const WAKE_PAYLOAD_MAX_AGE_MS = 90_000

export function isFreshWakePayload(payload: SendPayload, now = Date.now(), mtimeMs?: number): boolean {
	const createdAt = payload.createdAt
	if (typeof createdAt === "number" && Number.isFinite(createdAt) && createdAt > 0) {
		const age = now - createdAt
		if (age < -5_000) {
			return false
		}
		return age <= WAKE_PAYLOAD_MAX_AGE_MS
	}
	// Older skill copies omit createdAt. Trust a still-fresh file mtime instead of
	// discarding a just-written close-window payload.
	if (typeof mtimeMs === "number" && Number.isFinite(mtimeMs) && mtimeMs > 0) {
		const age = now - mtimeMs
		if (age < -5_000) {
			return false
		}
		return age <= WAKE_PAYLOAD_MAX_AGE_MS
	}
	return false
}

export function parseSendPayloadBody(body: string): SendPayload {
	const raw = body.trim()
	if (!raw) {
		return { text: "" }
	}
	if (raw.startsWith("{")) {
		try {
			const obj = JSON.parse(raw) as {
				id?: unknown
				text?: unknown
				token?: unknown
				createdAt?: unknown
				trigger?: unknown
			}
			if (obj && typeof obj === "object" && typeof obj.text === "string") {
				const id = typeof obj.id === "string" ? obj.id.trim() : ""
				const token = typeof obj.token === "string" ? obj.token.trim() : ""
				const trigger = typeof obj.trigger === "string" ? obj.trigger.trim() : ""
				const createdAt =
					typeof obj.createdAt === "number" && Number.isFinite(obj.createdAt) ? obj.createdAt : undefined
				return {
					id: id || undefined,
					text: obj.text,
					token: token || undefined,
					createdAt,
					trigger: trigger || undefined,
				}
			}
		} catch {
			// Fall through: treat the body as the message.
		}
	}
	return { text: raw }
}

export function defaultSendPayloadPath(): string {
	return path.join(os.homedir(), ".cache", "deeptask-self-wake", "send-payload.json")
}

export function defaultSendAckPath(token: string): string {
	const safeToken = token.replace(/[^a-zA-Z0-9_-]/g, "_")
	return path.join(os.homedir(), ".cache", "deeptask-self-wake", `send-ack-${safeToken}.json`)
}

export async function readSendPayload(textOrPath: string): Promise<SendPayload> {
	const raw = textOrPath.trim()
	if (!raw) {
		return { text: "" }
	}
	if (raw.startsWith("/") || raw.startsWith("file:")) {
		const filePath = raw.startsWith("file:") ? vscode.Uri.parse(raw).fsPath : raw
		try {
			const stat = await fs.stat(filePath)
			if (stat.isFile()) {
				return parseSendPayloadBody(await fs.readFile(filePath, "utf8"))
			}
		} catch {
			// Missing payload files must not become the chat body.
		}
		return { text: "" }
	}
	return parseSendPayloadBody(raw)
}

export async function readDefaultSendPayload(): Promise<SendPayload> {
	const filePath = defaultSendPayloadPath()
	try {
		return parseSendPayloadBody(await fs.readFile(filePath, "utf8"))
	} catch {
		return { text: "" }
	}
}

export async function consumeDefaultSendPayload(): Promise<SendPayload> {
	const filePath = defaultSendPayloadPath()
	let body = ""
	try {
		body = await fs.readFile(filePath, "utf8")
	} catch {
		return { text: "" }
	}
	try {
		await fs.unlink(filePath)
	} catch {
		// Lost the race: another consumer already took the file.
		return { text: "" }
	}
	return parseSendPayloadBody(body)
}

/** Drop a leftover wake file without parsing its prompt body. */
export async function discardDefaultSendPayload(): Promise<boolean> {
	const filePath = defaultSendPayloadPath()
	try {
		await fs.unlink(filePath)
		return true
	} catch {
		return false
	}
}

async function waitForVisibleWakeProvider(
	timeoutMs: number,
	registered?: ClineProvider,
	outputChannel?: { appendLine: (value: string) => void },
): Promise<ClineProvider | undefined> {
	if (registered) {
		return registered
	}
	const started = Date.now()
	while (true) {
		const visible =
			ClineProvider.getVisibleInstance() ??
			ClineProvider.getActiveInstances().find((provider) => provider.isViewVisible)
		if (visible) {
			return visible
		}
		if (Date.now() - started >= timeoutMs) {
			outputChannel?.appendLine("consumeWakePayload: no provider; leave payload file")
			return undefined
		}
		await new Promise((resolve) => setTimeout(resolve, 50))
	}
}

export function selectSendPayloadForAck(
	argPayload: SendPayload,
	firstAsPayload: SendPayload,
	filePayload: SendPayload,
): SendPayload {
	return argPayload.token ? argPayload : firstAsPayload.token ? firstAsPayload : filePayload
}

export async function sendPayloadAndAck(
	provider: ClineProvider,
	id: string,
	text: string,
	payload: SendPayload,
	outputChannel?: { appendLine: (value: string) => void },
): Promise<void> {
	await sendParallelConversationMessage(provider, id, text)
	await writeSendPayloadAck({ ...payload, id: payload.id || id }, outputChannel)
}

export async function writeSendPayloadAck(
	payload: SendPayload,
	outputChannel?: { appendLine: (value: string) => void },
): Promise<void> {
	const id = payload.id?.trim() ?? ""
	const token = payload.token?.trim() ?? ""
	if (!id || !token) {
		return
	}
	const ackPath = defaultSendAckPath(token)
	const tempPath = `${ackPath}.${process.pid}.${Date.now()}.tmp`
	await fs.mkdir(path.dirname(ackPath), { recursive: true })
	await fs.writeFile(
		tempPath,
		JSON.stringify({
			id,
			token,
			workspace: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? "",
			sidebarReady: true,
			status: "sent",
			sentAt: new Date().toISOString(),
		}),
		"utf8",
	)
	await fs.rename(tempPath, ackPath)
	outputChannel?.appendLine(`send payload: ack token=${token}`)
}

export async function consumeWakePayloadAfterSidebarReady(
	outputChannel?: { appendLine: (value: string) => void },
	timeoutMs = 8000,
	registered?: ClineProvider,
): Promise<boolean> {
	const visible = await waitForVisibleWakeProvider(timeoutMs, registered, outputChannel)
	if (!visible) {
		return false
	}

	const filePath = defaultSendPayloadPath()
	let mtimeMs: number | undefined
	try {
		const stat = await fs.stat(filePath)
		if (!stat.isFile()) {
			return false
		}
		mtimeMs = stat.mtimeMs
		const ageMs = Date.now() - stat.mtimeMs
		if (ageMs > WAKE_PAYLOAD_MAX_AGE_MS) {
			outputChannel?.appendLine(`consumeWakePayload: stale mtime ${Math.round(ageMs)}ms; unlink without parse`)
			await discardDefaultSendPayload()
			return false
		}
	} catch {
		return false
	}

	const peeked = await readDefaultSendPayload()
	const peekId = peeked.id?.trim() ?? ""
	const peekText = peeked.text?.trim() ?? ""
	if (!peekId || !peekText) {
		return false
	}
	if (!isFreshWakePayload(peeked, Date.now(), mtimeMs)) {
		outputChannel?.appendLine(`consumeWakePayload: discard stale payload id=${peekId}`)
		await discardDefaultSendPayload()
		return false
	}
	let provider = await resolveProviderForConversation(peekId)
	if (!provider) {
		const owned =
			(await visible?.parallelManager?.getConversation(stripCvPrefix(peekId))) ??
			visible?.parallelManager?.conversationForSession(stripCvPrefix(peekId))
		if (!owned || !visible) {
			outputChannel?.appendLine(`consumeWakePayload: conversation not found: ${peekId}; leave payload file`)
			return false
		}
		provider = visible
	}
	const target =
		(await provider.parallelManager?.getConversation(stripCvPrefix(peekId))) ??
		provider.parallelManager?.conversationForSession(stripCvPrefix(peekId))
	if (!isEmptySiblingConversation(target) && target?.sessionId && typeof provider.showTaskWithId === "function") {
		await provider.showTaskWithId(target.sessionId)
	}
	const payload = peeked
	const id = payload.id?.trim() ?? ""
	const text = payload.text?.trim() ?? ""
	if (!id || !text) {
		return false
	}
	outputChannel?.appendLine(`consumeWakePayload: send id=${id}`)
	await sendPayloadAndAck(provider, id, text, payload, outputChannel)
	await consumeDefaultSendPayload()
	return true
}

export async function resolveProviderForConversation(
	conversationId: string,
	_fallback?: ClineProvider,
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
	if (matches.length === 0) {
		// Never inject into the currently visible chat when the sibling is missing.
		return undefined
	}
	if (matches.length === 1) {
		return matches[0]!.provider
	}
	const byFolder = matches.find(({ provider, folderPath }) => folderMatchesCwd(folderPath, provider.cwd))
	if (byFolder) {
		return byFolder.provider
	}
	const visible = matches.find(({ provider }) => provider.isViewVisible)
	return visible?.provider ?? matches[0]!.provider
}
