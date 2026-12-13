// kilocode_change - new file
import {
	clineMessagesSnapshotCursor,
	extractTaskMessage,
	shouldLoadPersistedTranscript,
	shouldOmitEmptyBoundTranscript,
	shouldPostClineMessages,
	shouldPreserveTranscriptForMissingFocusedTask,
} from "../clineMessagesSnapshot"

describe("extractTaskMessage", () => {
	it("returns the leading say:task row", () => {
		expect(
			extractTaskMessage([
				{ ts: 1, type: "say", say: "task", text: "user prompt" },
				{ ts: 2, type: "say", say: "text", text: "later window row" },
			]),
		).toEqual({ ts: 1, type: "say", say: "task", text: "user prompt" })
	})

	it("normalizes a legacy say:text seed without treating a later page row as the title", () => {
		expect(extractTaskMessage([{ ts: 1, type: "say", say: "text", text: "legacy prompt" }])).toEqual({
			ts: 1,
			type: "say",
			say: "task",
			text: "legacy prompt",
		})
		expect(extractTaskMessage([{ ts: 99, type: "say", say: "api_req_started", text: "{}" }])).toBeUndefined()
		expect(extractTaskMessage([])).toBeUndefined()
	})

	it("does not treat a recycled tail say:text row as the conversation title", () => {
		expect(
			extractTaskMessage([{ ts: 400, type: "say", say: "text", text: "mid-history assistant row" }], {
				startIndex: 256,
			}),
		).toBeUndefined()
	})
})

describe("clineMessagesSnapshotCursor", () => {
	it("uses taskId, instanceId, and epoch without hashing contents", () => {
		expect(
			clineMessagesSnapshotCursor({
				taskId: "task-a",
				instanceId: "inst-1",
				epoch: 3,
			}),
		).toBe("task-a:inst-1:3")
	})

	it("treats a pending new conversation as empty even when a previous task is still on the stack", () => {
		expect(
			clineMessagesSnapshotCursor({
				pendingNewConversation: true,
				taskId: "task-a",
				instanceId: "inst-1",
				epoch: 9,
			}),
		).toBe("empty")
	})

	it("treats a missing task identity as empty", () => {
		expect(clineMessagesSnapshotCursor({ epoch: 1 })).toBe("empty")
		expect(clineMessagesSnapshotCursor({ taskId: "task-a", epoch: 1 })).toBe("empty")
	})
})

describe("shouldPreserveTranscriptForMissingFocusedTask", () => {
	it("preserves the current transcript while a focused conversation has no Task", () => {
		expect(
			shouldPreserveTranscriptForMissingFocusedTask({
				focusedConversationId: "conversation-a",
				hasFocusedTask: false,
			}),
		).toBe(true)
	})

	it("does not preserve an intentional new-chat empty transcript", () => {
		expect(
			shouldPreserveTranscriptForMissingFocusedTask({
				pendingNewConversation: true,
				focusedConversationId: "conversation-a",
				hasFocusedTask: false,
			}),
		).toBe(false)
	})
})

describe("shouldLoadPersistedTranscript", () => {
	it("loads disk when a bound conversation has an empty in-memory Task", () => {
		expect(
			shouldLoadPersistedTranscript({
				focusedSessionId: "task-a",
				memoryCount: 0,
			}),
		).toBe(true)
	})

	it("does not load disk for an intentional empty sibling", () => {
		expect(
			shouldLoadPersistedTranscript({
				pendingNewConversation: true,
				focusedSessionId: "task-a",
				memoryCount: 0,
			}),
		).toBe(false)
	})

	it("does not load disk while memory still has rows", () => {
		expect(
			shouldLoadPersistedTranscript({
				focusedSessionId: "task-a",
				memoryCount: 12,
			}),
		).toBe(false)
	})
})

describe("shouldOmitEmptyBoundTranscript", () => {
	it("omits an abort-empty bound chat until disk is ready", () => {
		expect(
			shouldOmitEmptyBoundTranscript({
				focusedSessionId: "task-a",
				memoryCount: 0,
				persistedAvailable: false,
			}),
		).toBe(true)
	})

	it("does not omit once the persisted tail is available", () => {
		expect(
			shouldOmitEmptyBoundTranscript({
				focusedSessionId: "task-a",
				memoryCount: 0,
				persistedAvailable: true,
			}),
		).toBe(false)
	})

	it("does not omit an intentional empty sibling", () => {
		expect(
			shouldOmitEmptyBoundTranscript({
				pendingNewConversation: true,
				focusedSessionId: "task-a",
				memoryCount: 0,
				persistedAvailable: false,
			}),
		).toBe(false)
	})
})

describe("shouldPostClineMessages", () => {
	it("omits the array when the cursor is unchanged", () => {
		expect(shouldPostClineMessages(false, "task-a:inst-1:3", "task-a:inst-1:3")).toBe(false)
	})

	it("posts the array on force even when the cursor is unchanged", () => {
		expect(shouldPostClineMessages(true, "task-a:inst-1:3", "task-a:inst-1:3")).toBe(true)
	})

	it("posts the array when the task, instance, or epoch changes", () => {
		expect(shouldPostClineMessages(false, "task-b:inst-1:3", "task-a:inst-1:3")).toBe(true)
		expect(shouldPostClineMessages(false, "task-a:inst-2:3", "task-a:inst-1:3")).toBe(true)
		expect(shouldPostClineMessages(false, "task-a:inst-1:4", "task-a:inst-1:3")).toBe(true)
		expect(shouldPostClineMessages(false, "empty", "task-a:inst-1:3")).toBe(true)
	})

	it("posts the first snapshot when no cursor has been sent yet", () => {
		expect(shouldPostClineMessages(false, "task-a:inst-1:0", undefined)).toBe(true)
	})
})
