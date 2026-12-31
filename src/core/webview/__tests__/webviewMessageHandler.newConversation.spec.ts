// npx vitest core/webview/__tests__/webviewMessageHandler.newConversation.spec.ts

import { webviewMessageHandler } from "../webviewMessageHandler"
import type { ClineProvider } from "../ClineProvider"
import { writeLastNewConversation } from "../../kilocode/parallel/lastNewConversation"

vi.mock("../../mentions/resolveImageMentions", () => ({
	resolveImageMentions: vi.fn(async ({ text, images }: { text: string; images?: string[] }) => ({ text, images })),
}))

vi.mock("vscode", () => ({
	window: {
		showWarningMessage: vi.fn(),
		showErrorMessage: vi.fn(),
		showInformationMessage: vi.fn(),
		createTextEditorDecorationType: vi.fn(() => ({ dispose: vi.fn() })),
	},
	workspace: {
		workspaceFolders: [{ uri: { fsPath: "/repo" } }],
	},
}))

vi.mock("../../kilocode/parallel/lastNewConversation", () => ({
	writeLastNewConversation: vi.fn(() => "/tmp/last-new-conversation.json"),
}))

describe("webviewMessageHandler - parallel.newConversation", () => {
	test("writes pending id and last-new-conversation.json", async () => {
		const createConversation = vi.fn().mockResolvedValue({
			id: "cv-empty",
			folderPath: "/repo",
			workspacePath: "/repo",
			createdAt: 1,
			lastActiveAt: 1,
		})
		const provider = {
			cwd: "/repo",
			getCurrentTask: vi.fn().mockReturnValue(undefined),
			parallelManager: {
				getFolders: vi.fn().mockResolvedValue([]),
				conversationForSession: vi.fn().mockReturnValue(undefined),
				folderPathForPath: vi.fn((cwd: string) => cwd),
				createConversation,
				broadcast: vi.fn().mockResolvedValue(undefined),
			},
			pendingNewConversation: undefined,
			postStateToWebview: vi.fn().mockResolvedValue(undefined),
			postMessageToWebview: vi.fn().mockResolvedValue(undefined),
		} as unknown as ClineProvider

		await webviewMessageHandler(provider, {
			type: "parallel.newConversation",
			values: { folderPath: "/repo", workspacePath: "/repo" },
		})

		expect(createConversation).toHaveBeenCalledWith("/repo", { workspacePath: "/repo" })
		expect(provider.pendingNewConversation).toEqual({
			id: "cv-empty",
			folderPath: "/repo",
			workspacePath: "/repo",
		})
		expect(writeLastNewConversation).toHaveBeenCalledWith({
			id: "cv-empty",
			folderPath: "/repo",
			workspacePath: "/repo",
		})
	})
})
