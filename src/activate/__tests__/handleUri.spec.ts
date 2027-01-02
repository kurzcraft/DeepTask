import { beforeEach, describe, expect, it, vi } from "vitest"
import type * as vscode from "vscode"

vi.mock("vscode", () => ({
	commands: { executeCommand: vi.fn().mockResolvedValue(undefined) },
	window: { createTextEditorDecorationType: vi.fn() },
}))

vi.mock("@roo-code/cloud", () => ({
	CloudService: {},
}))

vi.mock("../../core/webview/ClineProvider", () => ({
	ClineProvider: {
		getInstance: vi.fn(),
		getVisibleInstance: vi.fn(),
		sideBarId: "deeptask.SidebarProvider",
	},
}))

import { handleUri } from "../handleUri"

function uri(path: string, query = ""): vscode.Uri {
	return { path, query } as vscode.Uri
}

describe("handleUri", () => {
	beforeEach(() => {
		vi.clearAllMocks()
	})

	it("switches an existing chat by id and never treats that as a folder click", async () => {
		const vscodeApi = await import("vscode")
		await handleUri(uri("/selectConversation", "id=cv-sa"))
		expect(vscodeApi.commands.executeCommand).toHaveBeenCalledWith("deeptask.selectConversation", "cv-sa")
	})

	it("opens a sibling chat with the live left-rail folder hint", async () => {
		const vscodeApi = await import("vscode")
		await handleUri(uri("/newConversation", "folder=Scientist"))
		expect(vscodeApi.commands.executeCommand).toHaveBeenCalledWith("deeptask.newConversation", "Scientist")
	})

	it("accepts folderPath on /newChat as the same folder-name click", async () => {
		const vscodeApi = await import("vscode")
		await handleUri(uri("/newChat", "folderPath=/media/kurz/aleber/vscode/Scientist"))
		expect(vscodeApi.commands.executeCommand).toHaveBeenCalledWith(
			"deeptask.newConversation",
			"/media/kurz/aleber/vscode/Scientist",
		)
	})

	it("creates a parallel workspace then spawns an independent sibling", async () => {
		const vscodeApi = await import("vscode")
		await handleUri(uri("/createWorkspace", "name=ws-live&folder=Scientist"))
		expect(vscodeApi.commands.executeCommand).toHaveBeenCalledWith(
			"deeptask.createWorkspace",
			"ws-live",
			"Scientist",
		)
	})

	it("accepts workspaceName and folderPath on /newWorkspace", async () => {
		const vscodeApi = await import("vscode")
		await handleUri(uri("/newWorkspace", "workspaceName=ws-live&folderPath=/media/kurz/aleber/vscode/Scientist"))
		expect(vscodeApi.commands.executeCommand).toHaveBeenCalledWith(
			"deeptask.createWorkspace",
			"ws-live",
			"/media/kurz/aleber/vscode/Scientist",
		)
	})

	it("forwards file= as the payload path for sendConversationMessage to read", async () => {
		const vscodeApi = await import("vscode")
		await handleUri(uri("/sendConversationMessage", "id=cv-empty&file=/tmp/continue.txt"))
		expect(vscodeApi.commands.executeCommand).toHaveBeenCalledWith(
			"deeptask.sendConversationMessage",
			"cv-empty",
			"/tmp/continue.txt",
		)
	})

	it("forwards explicit text= as the message body", async () => {
		const vscodeApi = await import("vscode")
		await handleUri(uri("/sendConversationMessage", "id=cv-empty&text=wake"))
		expect(vscodeApi.commands.executeCommand).toHaveBeenCalledWith(
			"deeptask.sendConversationMessage",
			"cv-empty",
			"wake",
		)
	})
})
