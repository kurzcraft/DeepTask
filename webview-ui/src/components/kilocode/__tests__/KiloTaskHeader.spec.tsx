// npx vitest src/components/kilocode/__tests__/KiloTaskHeader.spec.tsx

import React from "react"
import { render, screen, fireEvent } from "@/utils/test-utils"

import KiloTaskHeader from "../KiloTaskHeader"

vi.mock("react-i18next", () => ({
	useTranslation: () => ({ t: (key: string) => key }),
	initReactI18next: { type: "3rdParty", init: vi.fn() },
}))

vi.mock("@/utils/vscode", () => ({
	vscode: { postMessage: vi.fn() },
}))

vi.mock("@src/context/ExtensionStateContext", () => ({
	useExtensionState: () => ({
		showTaskTimeline: true,
		showDiffStats: false,
		clineMessages: [],
		apiConfiguration: { apiProvider: "anthropic" },
		currentTaskItem: { id: "test-task-id" },
		customModes: [],
	}),
}))

vi.mock("@/components/ui/hooks/useSelectedModel", () => ({
	useSelectedModel: () => ({ id: "claude-3-opus", info: { contextWindow: 200000 } }),
}))

vi.mock("@/components/ui/hooks/kilocode/useTaskDiffStats", () => ({
	useTaskDiffStats: () => ({ added: 0, removed: 0 }),
}))

vi.mock("../../chat/CopyUserPromptButton", () => ({
	CopyUserPromptButton: () => <button data-testid="copy-user-prompt">copy</button>,
}))

vi.mock("../../chat/ContextWindowProgress", () => ({
	ContextWindowProgress: () => <div data-testid="context-window-progress" />,
}))

vi.mock("../../chat/TaskTimeline", () => ({
	TaskTimeline: () => <div data-testid="task-timeline" />,
}))

vi.mock("../../chat/TaskActions", () => ({
	TaskActions: () => null,
}))

vi.mock("../../chat/ShareButton", () => ({
	ShareButton: () => null,
}))

vi.mock("../../chat/TodoListDisplay", () => ({
	TodoListDisplay: ({ todos }: { todos?: Array<{ id?: string; content: string }> }) => (
		<div>
			{(todos ?? []).map((todo) => (
				<div key={todo.id ?? todo.content}>{todo.content}</div>
			))}
		</div>
	),
}))

vi.mock("../DiffStatsDisplay", () => ({
	default: () => null,
}))

describe("KiloTaskHeader collapse", () => {
	const longPrompt = "First line of the user prompt\nSecond line that must stay visible"
	const defaultProps = {
		task: { type: "say" as const, ts: Date.now(), text: longPrompt, images: [] },
		tokensIn: 100,
		tokensOut: 50,
		totalCost: 0.05,
		contextTokens: 200,
		buttonsDisabled: false,
		handleCondenseContext: vi.fn(),
		onClose: vi.fn(),
		groupedMessages: [],
	}

	it("shows only the first line while collapsed", () => {
		render(<KiloTaskHeader {...defaultProps} />)
		const prompt = screen.getByTestId("user-prompt-text")
		expect(prompt).toHaveTextContent("First line of the user prompt")
		expect(prompt).not.toHaveTextContent("Second line that must stay visible")
		expect(prompt.className).toContain("text-ellipsis")
		expect(prompt.className).toContain("whitespace-nowrap")
		expect(prompt.className.split(/\s+/)).not.toContain("hidden")
		expect(screen.queryByTestId("user-prompt-expanded")).not.toBeInTheDocument()
		expect(screen.getByTestId("collapsed-context-bar")).toBeInTheDocument()
		expect(screen.getByTestId("context-window-progress")).toBeInTheDocument()
		expect(screen.getByTestId("task-timeline")).toBeInTheDocument()
		expect(screen.queryByTestId("context-window-label")).not.toBeInTheDocument()
	})

	it("keeps native todos visible while the first prompt stays collapsed", () => {
		render(
			<KiloTaskHeader
				{...defaultProps}
				todos={[{ id: "1", content: "Write the paper", status: "in_progress" }]}
			/>,
		)
		expect(screen.getByText("Write the paper")).toBeInTheDocument()
		expect(screen.queryByTestId("user-prompt-expanded")).not.toBeInTheDocument()
		fireEvent.click(screen.getByTestId("user-prompt-text"))
		expect(screen.getByText("Write the paper")).toBeInTheDocument()
		expect(screen.getByTestId("user-prompt-expanded")).toBeInTheDocument()
	})

	it("wraps the full prompt after expand and caps its height", () => {
		render(<KiloTaskHeader {...defaultProps} />)
		fireEvent.click(screen.getByTestId("user-prompt-text"))
		expect(screen.getByTestId("user-prompt-text").className.split(/\s+/)).toContain("hidden")
		const expanded = screen.getByTestId("user-prompt-expanded")
		expect(expanded.className).toContain("max-h-48")
		expect(expanded.className).toContain("overflow-y-auto")
		expect(expanded).toHaveTextContent("First line of the user prompt")
		expect(expanded).toHaveTextContent("Second line that must stay visible")
		expect(screen.getByTestId("context-window-progress")).toBeInTheDocument()
		expect(screen.getByTestId("context-window-label")).toBeInTheDocument()
		expect(screen.getByTestId("task-timeline")).toBeInTheDocument()
	})
})
