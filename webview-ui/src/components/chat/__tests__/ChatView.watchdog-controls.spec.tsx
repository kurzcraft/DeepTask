// npx vitest run src/components/chat/__tests__/ChatView.watchdog-controls.spec.tsx

import React from "react"
import { render, fireEvent, act, cleanup, waitFor } from "@/utils/test-utils"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"

import { ExtensionStateContextProvider } from "@src/context/ExtensionStateContext"
import { vscode } from "@src/utils/vscode"

import ChatView, { ChatViewProps, DEAD_LETTER_GRACE_MS } from "../ChatView"

// Mock vscode API
vi.mock("@src/utils/vscode", () => ({
	vscode: {
		postMessage: vi.fn(),
	},
}))

// Mock use-sound hook
vi.mock("use-sound", () => ({
	default: vi.fn().mockImplementation(() => {
		return [vi.fn()]
	}),
}))

// Mock components
vi.mock("../BrowserSessionRow", () => ({
	default: () => null,
}))

vi.mock("../ChatRow", () => ({
	default: () => null,
}))

vi.mock("../AutoApproveMenu", () => ({
	default: () => null,
}))

vi.mock("../common/VersionIndicator", () => ({
	default: () => null,
}))

vi.mock("@src/components/modals/Announcement", () => ({
	default: () => null,
}))

vi.mock("@src/components/welcome/RooCloudCTA", () => ({
	default: () => null,
}))

vi.mock("@src/components/welcome/RooTips", () => ({
	default: () => null,
}))

vi.mock("@src/components/welcome/RooHero", () => ({
	default: () => null,
}))

vi.mock("../common/TelemetryBanner", () => ({
	default: () => null,
}))

// Mock i18n at the exact hook ChatView uses.
vi.mock("@src/i18n/TranslationContext", () => ({
	useAppTranslation: () => ({
		t: (key: string) => key,
		i18n: { language: "en" },
	}),
}))

vi.mock("react-i18next", () => ({
	useTranslation: () => ({
		t: (key: string) => key,
		i18n: { language: "en" },
	}),
	initReactI18next: {
		type: "3rdParty",
		init: () => {},
	},
	Trans: ({ i18nKey }: { i18nKey: string }) => <>{i18nKey}</>,
}))

vi.mock("../ChatRow", () => ({
	default: function MockChatRow({ message }: { message: { ts: number; say?: string; ask?: string } }) {
		return <div data-testid="chat-row">{JSON.stringify(message)}</div>
	},
}))

vi.mock("../AutoApproveMenu", () => ({
	default: () => null,
}))

vi.mock("../../kilocode/parallel/ParallelRail", () => ({
	ParallelRail: () => null,
}))

vi.mock("../../kilocode/parallel/WorkspaceBar", () => ({
	WorkspaceBar: () => null,
}))

vi.mock("../../kilocode/parallel/UserMessageRail", () => ({
	UserMessageRail: () => null,
}))

vi.mock("../../kilocode/KiloTaskHeader", () => ({
	default: () => null,
}))

vi.mock("../../kilocode/BottomControls", () => ({
	default: () => null,
}))

vi.mock("../../kilocode/chat/IdeaSuggestionsBox", () => ({
	IdeaSuggestionsBox: () => null,
}))

vi.mock("../../kilocode/KilocodeNotifications", () => ({
	KilocodeNotifications: () => null,
}))

vi.mock("../BrowserActionRow", () => ({
	default: () => null,
}))

vi.mock("../BrowserSessionStatusRow", () => ({
	default: () => null,
}))

vi.mock("../Announcement", () => ({
	default: () => null,
}))

vi.mock("../SystemPromptWarning", () => ({
	default: () => null,
}))

vi.mock("../CheckpointWarning", () => ({
	CheckpointWarning: () => null,
}))

vi.mock("../ReviewScopeSelector", () => ({
	ReviewScopeSelector: () => null,
}))

vi.mock("../../common/TelemetryBanner", () => ({
	default: () => null,
}))

vi.mock("../../common/GitHubStarButton", () => ({
	GitHubStarButton: () => null,
}))

vi.mock("../../history/HistoryPreview", () => ({
	default: () => null,
}))

vi.mock("react-virtuoso", () => ({
	Virtuoso: React.forwardRef(function MockVirtuoso(
		{
			data,
			itemContent,
			className,
		}: {
			data: Array<{ ts: number }>
			itemContent: (index: number, item: { ts: number }) => React.ReactNode
			className?: string
		},
		_ref: React.ForwardedRef<unknown>,
	) {
		const isChatList = className?.includes("scrollable") ?? false
		return (
			<div data-testid={isChatList ? "chat-virtuoso-item-list" : "virtuoso-item-list"}>
				{data.map((item, index) => (
					<div key={item.ts} data-testid={`virtuoso-item-${index}`}>
						{itemContent(index, item)}
					</div>
				))}
			</div>
		)
	}),
}))

vi.mock("../ChatTextArea", () => {
	const ChatTextAreaComponent = React.forwardRef(function MockChatTextArea(
		_props: any,
		ref: React.ForwardedRef<{ focus: () => void }>,
	) {
		React.useImperativeHandle(ref, () => ({
			focus: vi.fn(),
		}))
		return <div data-testid="chat-textarea" />
	})

	return {
		default: ChatTextAreaComponent,
		ChatTextArea: ChatTextAreaComponent,
	}
})

// Mock VSCode components
vi.mock("@vscode/webview-ui-toolkit/react", () => ({
	VSCodeButton: ({ children, onClick, ...rest }: any) => (
		<button data-testid={(rest as any)["data-testid"] || "vscode-button"} onClick={onClick}>
			{children}
		</button>
	),
	VSCodeLink: ({ children, href }: any) => <a href={href}>{children}</a>,
}))

// Mock window.postMessage to trigger state hydration
const mockPostMessage = (state: any) => {
	window.postMessage(
		{
			type: "state",
			state: {
				version: "1.0.0",
				clineMessages: [],
				taskHistory: [],
				shouldShowAnnouncement: false,
				allowedCommands: [],
				alwaysAllowExecute: false,
				cloudIsAuthenticated: false,
				telemetrySetting: "enabled",
				mode: "code",
				customModes: [],
				...state,
			},
		},
		"*",
	)
}

const defaultProps: ChatViewProps = {
	isHidden: false,
	showAnnouncement: false,
	hideAnnouncement: () => {},
}

const queryClient = new QueryClient()

const renderChatView = (props: Partial<ChatViewProps> = {}) => {
	return render(
		<ExtensionStateContextProvider>
			<QueryClientProvider client={queryClient}>
				<ChatView {...defaultProps} {...props} />
			</QueryClientProvider>
		</ExtensionStateContextProvider>,
	)
}

// Real timers: fake-timer setTimeout captures ChatView follow-output /
// interval / ChatRow work as 0-delay loops and OOMs the runner.
// postMessage hydration is async — wait for the action row, not a single tick.
const settle = () =>
	waitFor(
		() => {
			expect(document.querySelector('[data-testid="chat-textarea"]')).not.toBeNull()
		},
		{ timeout: 2000 },
	)

const waitForActionButtons = () =>
	waitFor(
		() => {
			expect(document.querySelectorAll("button").length).toBeGreaterThan(0)
		},
		{ timeout: 2000 },
	)

const waitForWatchdog = () =>
	waitFor(
		() => {
			expect(document.querySelector('[data-testid="watchdog-controls"]')).not.toBeNull()
		},
		{ timeout: DEAD_LETTER_GRACE_MS + 1500 },
	)

const waitPastGrace = () =>
	act(async () => {
		await new Promise((resolve) => setTimeout(resolve, DEAD_LETTER_GRACE_MS + 150))
	})

describe("ChatView - control watchdog fallback row", () => {
	beforeEach(() => {
		vi.clearAllMocks()
	})

	afterEach(() => {
		cleanup()
	})

	it("renders watchdog row in the dead-letter window after a primary click into silence", async () => {
		renderChatView()

		// Stage 1: pending resume_task ask renders the normal Resume/Terminate row.
		mockPostMessage({
			clineMessages: [
				{ type: "say", ts: 100, say: "task", text: "Fix the bug" },
				{ type: "ask", ts: 200, ask: "resume_task", text: "task completed" },
			],
		})
		await waitForActionButtons()

		// Normal action row visible, watchdog hidden.
		expect(document.querySelector('[data-testid="watchdog-controls"]')).toBeNull()
		const normalButtons = Array.from(document.querySelectorAll('button[data-testid="vscode-button"]'))
		expect(normalButtons.length).toBeGreaterThan(0)

		// Stage 2: click Resume. The host would remove the ask; simulate the
		// dead-letter case by replacing messages with a settled trailing
		// command_output (ask deleted, no live execution, no streaming).
		await act(async () => {
			fireEvent.click(normalButtons[0])
		})
		mockPostMessage({
			clineMessages: [
				{ type: "say", ts: 100, say: "task", text: "Fix the bug" },
				{ type: "say", ts: 300, say: "command_output", text: "still running...", partial: false },
			],
		})
		await settle()

		// Before the grace window elapses, the watchdog must stay hidden.
		expect(document.querySelector('[data-testid="watchdog-controls"]')).toBeNull()

		// Advance past the grace period: host stayed silent (no new messages,
		// no controls) -> dead letter confirmed -> fallback row renders.
		await waitForWatchdog()

		const watchdog = document.querySelector('[data-testid="watchdog-controls"]')
		expect(watchdog).not.toBeNull()
	})

	// kilocode_change start: cancellation must not be acknowledged by late output.
	const streamingMessages = [
		{ type: "say", ts: 100, say: "task", text: "Run the script" },
		{ type: "say", ts: 200, say: "api_req_started", text: JSON.stringify({ request: "test" }) },
		{ type: "say", ts: 300, say: "text", text: "working", partial: true },
	]
	const getCancel = () =>
		Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(
			(button) => button.textContent === "chat:cancel.title",
		)!

	it("keeps live Cancel clickable after cancel and does not stack a watchdog row", async () => {
		renderChatView()
		mockPostMessage({ clineMessages: streamingMessages, isActivelyRunning: true })
		await waitForActionButtons()
		expect(getCancel()).toBeDefined()
		fireEvent.click(getCancel())
		await settle()
		mockPostMessage({
			clineMessages: [
				...streamingMessages,
				{ type: "say", ts: 400, say: "text", text: "late output", partial: true },
			],
			isActivelyRunning: true,
		})
		await settle()
		await waitPastGrace()
		expect(document.querySelector('[data-testid="watchdog-controls"]')).toBeNull()
		const cancelButtons = Array.from(document.querySelectorAll("button")).filter(
			(button) => button.textContent === "chat:cancel.title",
		)
		expect(cancelButtons).toHaveLength(1)
		expect(cancelButtons[0].disabled).toBe(false)
		fireEvent.click(cancelButtons[0])
		await settle()
		expect(
			vi.mocked(vscode.postMessage).mock.calls.filter(([message]) => message.type === "cancelTask"),
		).toHaveLength(2)
	})

	it("does not stack watchdog on live Cancel after the grace window", async () => {
		renderChatView()
		mockPostMessage({ clineMessages: streamingMessages, isActivelyRunning: true })
		await waitForActionButtons()
		fireEvent.click(getCancel())
		await settle()
		await waitPastGrace()
		expect(document.querySelector('[data-testid="watchdog-cancel"]')).toBeNull()
		expect(getCancel().disabled).toBe(false)
	})

	it("does not carry an armed cancellation into another conversation", async () => {
		renderChatView()
		mockPostMessage({ clineMessages: streamingMessages, isActivelyRunning: true })
		await waitForActionButtons()
		fireEvent.click(getCancel())
		await settle()
		mockPostMessage({
			isActivelyRunning: true,
			clineMessages: [
				{ type: "say", ts: 500, say: "task", text: "Different conversation" },
				{ type: "say", ts: 600, say: "api_req_started", text: JSON.stringify({ request: "other" }) },
				{ type: "say", ts: 700, say: "text", text: "still working", partial: true },
			],
		})
		await settle()
		// Switching conversations disarms the previous cancel latch immediately.
		// Do not flush the grace window here: fake-timer setTimeout still
		// captures ChatRow/interval work and a multi-second advance OOMs.
		expect(document.querySelector('[data-testid="watchdog-controls"]')).toBeNull()
		expect(getCancel().disabled).toBe(false)
	})

	it("does not keep Cancel or force-continue on an idle unfinished api_req_started transcript", async () => {
		renderChatView()
		mockPostMessage({
			isActivelyRunning: false,
			clineMessages: [
				{ type: "say", ts: 100, say: "task", text: "Historical task" },
				{ type: "say", ts: 200, say: "api_req_started", text: JSON.stringify({ request: "stale" }) },
			],
		})
		await settle()
		expect(document.querySelector('[data-testid="dispatch-proceed-fallback"]')).toBeNull()
		expect(document.querySelector('[data-testid="watchdog-controls"]')).toBeNull()
		expect(
			Array.from(document.querySelectorAll("button")).find(
				(button) => button.textContent === "chat:cancel.title",
			),
		).toBeUndefined()
		expect(
			Array.from(document.querySelectorAll("button")).find(
				(button) => button.textContent === "chat:proceedWhileRunning.title",
			),
		).toBeUndefined()
	})
	// kilocode_change end

	it("does not render the watchdog when regular controls are visible", async () => {
		renderChatView()

		mockPostMessage({
			clineMessages: [
				{ type: "say", ts: 100, say: "task", text: "Fix the bug" },
				{ type: "ask", ts: 200, ask: "resume_task", text: "task completed" },
			],
		})
		await waitForActionButtons()

		const watchdog = document.querySelector('[data-testid="watchdog-controls"]')
		expect(watchdog).toBeNull()
	})

	it("does not render the watchdog on an idle settled completion (soft completion)", async () => {
		renderChatView()

		mockPostMessage({
			clineMessages: [
				{ type: "say", ts: 100, say: "task", text: "Fix the bug" },
				{ type: "say", ts: 200, say: "completion_result", text: "done" },
			],
		})
		await settle()

		// Soft completion: even after the full grace window nothing may appear.
		await waitPastGrace()

		const watchdog = document.querySelector('[data-testid="watchdog-controls"]')
		expect(watchdog).toBeNull()
	})

	it("watchdog Cancel posts cancelTask and does not stack on Resume", async () => {
		renderChatView()

		mockPostMessage({
			clineMessages: [
				{ type: "say", ts: 100, say: "task", text: "Fix the bug" },
				{ type: "ask", ts: 200, ask: "resume_task", text: "task completed" },
			],
		})
		await waitForActionButtons()

		// Click Resume then dead-letter: ask removed, settled command_output
		// tail (no live execution), host silent.
		const normalButtons = Array.from(document.querySelectorAll('button[data-testid="vscode-button"]'))
		expect(normalButtons.length).toBeGreaterThan(0)
		await act(async () => {
			fireEvent.click(normalButtons[0])
		})
		mockPostMessage({
			clineMessages: [
				{ type: "say", ts: 100, say: "task", text: "Fix the bug" },
				{ type: "say", ts: 300, say: "command_output", text: "still running...", partial: false },
			],
		})
		await settle()
		await waitForWatchdog()

		const watchdog = document.querySelector('[data-testid="watchdog-controls"]')
		expect(watchdog).not.toBeNull()

		const buttons = watchdog!.querySelectorAll("button")
		expect(buttons.length).toBe(1)

		await act(async () => {
			fireEvent.click(buttons[0])
		})
		const cancelCall = (vscode.postMessage as any).mock.calls.find(
			(call: any[]) => call[0]?.type === "cancelTask",
		)
		expect(cancelCall).toBeDefined()
	})

	it("clears didClickCancel after settle so Resume is not hidden under watchdog", async () => {
		renderChatView()
		mockPostMessage({ clineMessages: streamingMessages, isActivelyRunning: true })
		await waitForActionButtons()
		fireEvent.click(getCancel())
		await settle()
		mockPostMessage({
			isActivelyRunning: false,
			clineMessages: [
				{ type: "say", ts: 100, say: "task", text: "Run the script" },
				{ type: "ask", ts: 500, ask: "resume_task", text: "task paused" },
			],
		})
		await waitFor(
			() => {
				const labels = Array.from(document.querySelectorAll("button")).map((button) => button.textContent)
				expect(labels.filter((text) => text === "chat:resumeTask.title")).toHaveLength(1)
				expect(labels.filter((text) => text === "chat:terminate.title")).toHaveLength(1)
			},
			{ timeout: 2000 },
		)
		expect(document.querySelector('[data-testid="watchdog-controls"]')).toBeNull()
		const labels = Array.from(document.querySelectorAll("button")).map((button) => button.textContent)
		expect(labels.filter((text) => text === "chat:cancel.title")).toHaveLength(0)
		expect(labels.filter((text) => text === "chat:proceedWhileRunning.title")).toHaveLength(0)
	})

	it("restores Resume/Terminate after cancel settle when last row is leftover partial, not resume_task", async () => {
		renderChatView()
		mockPostMessage({ clineMessages: streamingMessages, isActivelyRunning: true })
		await waitForActionButtons()
		fireEvent.click(getCancel())
		await settle()
		mockPostMessage({
			isActivelyRunning: false,
			clineMessages: [
				{ type: "say", ts: 100, say: "task", text: "Run the script" },
				{
					type: "say",
					ts: 200,
					say: "api_req_started",
					text: JSON.stringify({ request: "test", cancelReason: "user_cancelled" }),
				},
				{ type: "say", ts: 300, say: "text", text: "working", partial: true },
			],
		})
		await waitFor(
			() => {
				const labels = Array.from(document.querySelectorAll("button")).map((button) => button.textContent)
				expect(labels.filter((text) => text === "chat:resumeTask.title")).toHaveLength(1)
				expect(labels.filter((text) => text === "chat:terminate.title")).toHaveLength(1)
			},
			{ timeout: 2000 },
		)
		const labels = Array.from(document.querySelectorAll("button")).map((button) => button.textContent)
		expect(labels.filter((text) => text === "chat:cancel.title")).toHaveLength(0)
		expect(document.querySelector('[data-testid="watchdog-controls"]')).toBeNull()
	})

	it("restores Resume after cancel settle even when leftover shell has no exited", async () => {
		renderChatView()
		mockPostMessage({
			currentTaskItem: { id: "command-task", number: 1, ts: 100 },
			clineMessages: streamingMessages,
			isActivelyRunning: true,
		})
		await waitForActionButtons()
		await act(async () => {
			window.postMessage(
				{
					type: "commandExecutionStatus",
					text: JSON.stringify({
						executionId: "leftover-shell",
						status: "started",
						command: "sleep 999",
						taskId: "command-task",
					}),
				},
				"*",
			)
		})
		await waitForActionButtons()
		fireEvent.click(getCancel())
		await settle()
		mockPostMessage({
			currentTaskItem: { id: "command-task", number: 1, ts: 100 },
			isActivelyRunning: false,
			clineMessages: [
				{ type: "say", ts: 100, say: "task", text: "Run the script" },
				{
					type: "say",
					ts: 200,
					say: "api_req_started",
					text: JSON.stringify({ request: "test", cancelReason: "user_cancelled" }),
				},
				{ type: "say", ts: 300, say: "text", text: "working", partial: true },
			],
		})
		await waitFor(
			() => {
				const labels = Array.from(document.querySelectorAll("button")).map((button) => button.textContent)
				expect(labels.filter((text) => text === "chat:resumeTask.title")).toHaveLength(1)
				expect(labels.filter((text) => text === "chat:terminate.title")).toHaveLength(1)
			},
			{ timeout: 2000 },
		)
		const labels = Array.from(document.querySelectorAll("button")).map((button) => button.textContent)
		expect(labels.filter((text) => text === "chat:cancel.title")).toHaveLength(0)
		expect(document.querySelector('[data-testid="watchdog-controls"]')).toBeNull()
	})

	it("clears cancel and force-continue controls when the conversation is emptied", async () => {
		renderChatView()
		mockPostMessage({
			currentTaskItem: { id: "command-task", number: 1, ts: 100 },
			clineMessages: streamingMessages,
			isActivelyRunning: true,
		})
		await waitForActionButtons()
		fireEvent.click(getCancel())
		await settle()
		mockPostMessage({
			currentTaskItem: { id: "command-task", number: 1, ts: 100 },
			clineMessages: [],
			isActivelyRunning: false,
		})

		await waitFor(() => {
			const labels = Array.from(document.querySelectorAll("button")).map((button) => button.textContent)
			expect(labels).not.toContain("chat:resumeTask.title")
			expect(labels).not.toContain("chat:cancel.title")
			expect(labels).not.toContain("chat:terminate.title")
			expect(document.querySelector('[data-testid="watchdog-controls"]')).toBeNull()
		})
	})

	it("does not keep Force Continue after switching into an idle chat with a restored ask", async () => {
		renderChatView()
		mockPostMessage({
			currentTaskItem: { id: "running-task", number: 1, ts: 100 },
			clineMessages: streamingMessages,
			isActivelyRunning: true,
		})
		await waitForActionButtons()
		fireEvent.click(getCancel())
		await settle()

		mockPostMessage({
			currentTaskItem: { id: "idle-task", number: 2, ts: 200 },
			clineMessages: [
				{ type: "say", say: "text", text: "hello", ts: 1 },
				{ type: "ask", ask: "command", text: "ls", ts: 2 },
			],
			isActivelyRunning: false,
		})

		await waitFor(() => {
			expect(document.querySelector('[data-testid="watchdog-controls"]')).toBeNull()
			const labels = Array.from(document.querySelectorAll("button")).map((button) => button.textContent)
			expect(labels).not.toContain("chat:proceedWhileRunning.title")
		})
	})
})
