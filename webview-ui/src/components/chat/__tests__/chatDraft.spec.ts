// kilocode_change - new file
// pnpm --filter @roo-code/vscode-webview test src/components/chat/__tests__/chatDraft.spec.ts

import { vscode } from "@src/utils/vscode"

import { readChatDraft, writeChatDraft } from "../chatDraft"

vi.mock("@src/utils/vscode", () => {
	let state: unknown

	return {
		vscode: {
			getState: vi.fn(() => state),
			setState: vi.fn((next: unknown) => {
				state = next
				return next
			}),
		},
	}
})

describe("chatDraft", () => {
	beforeEach(() => {
		vi.mocked(vscode.setState).mockClear()
		vscode.setState(undefined)
		vi.mocked(vscode.setState).mockClear()
	})

	it("reads an empty draft when webview state is missing", () => {
		expect(readChatDraft()).toBe("")
	})

	it("round-trips a typed draft across a document recycle", () => {
		writeChatDraft("未发送的输入")
		expect(readChatDraft()).toBe("未发送的输入")
		expect(vscode.setState).toHaveBeenCalledWith({ chatDraft: "未发送的输入" })
	})

	it("restores the last focused composer on recycle remount without an id", () => {
		writeChatDraft("keep-after-recycle", "cv-live")
		expect(readChatDraft()).toBe("keep-after-recycle")
		expect(readChatDraft("cv-live")).toBe("keep-after-recycle")
	})

	it("does not let an empty sibling inherit the previous conversation draft", () => {
		writeChatDraft("previous unsent prompt", "cv-old")
		expect(readChatDraft("cv-new")).toBe("")
		writeChatDraft("", "cv-new")
		expect(readChatDraft()).toBe("")
		expect(readChatDraft("cv-new")).toBe("")
		expect(readChatDraft("cv-old")).toBe("previous unsent prompt")
	})

	it("clears the draft after send without wiping unrelated webview state", () => {
		vscode.setState({ other: 1, chatDraft: "keep me" })
		writeChatDraft("")
		expect(readChatDraft()).toBe("")
		expect(vscode.getState()).toEqual({ other: 1 })
	})

	it("ignores a non-string draft value", () => {
		vscode.setState({ chatDraft: 12 })
		expect(readChatDraft()).toBe("")
	})

	it("no-ops when getState/setState are missing from the vscode mock", () => {
		const originalGet = vscode.getState
		const originalSet = vscode.setState
		;(vscode as { getState?: unknown }).getState = undefined
		;(vscode as { setState?: unknown }).setState = undefined

		expect(readChatDraft()).toBe("")
		expect(() => writeChatDraft("x")).not.toThrow()

		vscode.getState = originalGet
		vscode.setState = originalSet
	})
})
