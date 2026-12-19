import { fireEvent, render, screen } from "@/utils/test-utils"
import { ParallelSessionPanel } from "../ParallelSessionPanel"
import { resumeParallelSession } from "../parallelSessionActions"

const { mockUseExtensionState, mockResumeParallelSession } = vi.hoisted(() => ({
	mockUseExtensionState: vi.fn(),
	mockResumeParallelSession: vi.fn(),
}))

vi.mock("@/i18n/TranslationContext", () => ({
	useAppTranslation: () => ({ t: (key: string) => key }),
}))

vi.mock("@/context/ExtensionStateContext", () => ({
	useExtensionState: mockUseExtensionState,
}))

vi.mock("../parallelSessionActions", () => ({
	resumeParallelSession: mockResumeParallelSession,
}))

vi.mock("react-virtuoso", () => ({
	Virtuoso: () => <div data-testid="transcript" />,
}))

vi.mock("@/components/chat/ChatRow", () => ({ default: () => null }))
vi.mock("../UserMessageRail", () => ({ UserMessageRail: () => null }))

describe("ParallelSessionPanel", () => {
	beforeEach(() => {
		vi.clearAllMocks()
		mockUseExtensionState.mockReturnValue({
			parallelSessions: {
				"child-session": {
					sessionId: "child-session",
					taskId: "child-task",
					parentTaskId: "parent-task",
					label: "Cancelled child",
					task: "Continue implementation",
					status: "cancelled",
					startedAt: 1,
				},
			},
			parallelSessionMessages: { "child-session": [] },
			parallelWorkspaces: [],
		})
	})

	test("resumes a cancelled session through the shared action", () => {
		render(<ParallelSessionPanel selectedId="child-session" onClose={vi.fn()} />)

		fireEvent.click(screen.getByTestId("parallel-session-resume"))

		expect(resumeParallelSession).toHaveBeenCalledWith("child-session")
		expect(mockResumeParallelSession).toHaveBeenCalledTimes(1)
	})
})
