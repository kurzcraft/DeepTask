import { render, screen, fireEvent } from "@/utils/test-utils"
import { ParallelRail } from "../ParallelRail"
import type { ParallelConversation, ParallelFolder, ParallelSession, ParallelWorkspace } from "@roo-code/types"
import { vscode } from "@/utils/vscode"

vi.mock("@/i18n/TranslationContext", () => ({
	useAppTranslation: () => ({
		t: (key: string, options?: { name?: string }) => (options?.name ? `${key}:${options.name}` : key),
	}),
}))

const makeSession = (overrides?: Partial<ParallelSession>): ParallelSession => ({
	sessionId: "sa-1",
	taskId: "sa-1",
	parentTaskId: "parent-1",
	label: "impl-x",
	task: "Implement X",
	status: "running",
	startedAt: 1,
	...overrides,
})

const makeFolder = (overrides?: Partial<ParallelFolder>): ParallelFolder => ({
	name: "my-project",
	path: "/home/user/my-project",
	kind: "main",
	createdAt: 1,
	...overrides,
})

const makeWorkspace = (overrides?: Partial<ParallelWorkspace>): ParallelWorkspace => ({
	name: "refactor-auth",
	path: "/home/user/my-project/.kilocode/worktrees/refactor-auth",
	branch: "deeptask/refactor-auth",
	baseBranch: "main",
	status: "available",
	folderPath: "/home/user/my-project",
	createdAt: 1,
	updatedAt: 1,
	...overrides,
})

const makeConversation = (overrides?: Partial<ParallelConversation>): ParallelConversation => ({
	id: "cv-1",
	folderPath: "/home/user/my-project",
	workspacePath: "/home/user/my-project",
	title: "Fix the login bug",
	sessionId: "task-1",
	createdAt: 1,
	lastActiveAt: 2,
	...overrides,
})

describe("ParallelRail", () => {
	const onSelect = vi.fn()

	beforeEach(() => {
		vi.clearAllMocks()
		vi.spyOn(vscode, "postMessage").mockImplementation(() => undefined as never)
	})

	test("renders header actions with an empty list and no placeholder text", () => {
		render(<ParallelRail sessions={[]} workspaces={[]} folders={[]} conversations={[]} onSelect={onSelect} />)
		expect(screen.getByTestId("parallel-new-conversation")).toBeInTheDocument()
		expect(screen.getByTestId("parallel-open-folder")).toBeInTheDocument()
		expect(screen.queryByTestId("parallel-rail-html-apps")).not.toBeInTheDocument()
		expect(screen.queryByTestId("parallel-rail-session")).not.toBeInTheDocument()
		expect(screen.queryByTestId("parallel-rail-folder")).not.toBeInTheDocument()
		expect(screen.queryByTestId("parallel-rail-conversation")).not.toBeInTheDocument()
		expect(screen.queryByText(/conversations/i)).not.toBeInTheDocument()
	})

	test("nests an html folder beside workspaces inside each folder", () => {
		render(
			<ParallelRail
				sessions={[]}
				workspaces={[makeWorkspace()]}
				folders={[makeFolder(), makeFolder({ name: "other", path: "/home/user/other", createdAt: 2 })]}
				conversations={[]}
				currentFolderPath="/home/user/my-project"
				htmlApps={[
					{
						path: "/home/user/my-project/dashboard.html",
						name: "dashboard.html",
						folderPath: "/home/user/my-project",
					},
					{
						path: "/home/user/other/wake.html",
						name: "wake.html",
						folderPath: "/home/user/other",
					},
				]}
				onSelect={onSelect}
			/>,
		)
		const folderToggles = screen.getAllByTestId("parallel-rail-folder")
		expect(folderToggles).toHaveLength(2)
		fireEvent.click(folderToggles[1]!)
		const htmlFolders = screen.getAllByTestId("parallel-rail-html-apps")
		expect(htmlFolders).toHaveLength(2)
		expect(htmlFolders[0]).toHaveAttribute("data-folder-path", "/home/user/my-project")
		expect(htmlFolders[1]).toHaveAttribute("data-folder-path", "/home/user/other")
		const rows = screen.getAllByTestId("parallel-rail-html-app")
		expect(rows).toHaveLength(2)
		expect(rows[0]).toHaveTextContent("dashboard.html")
		expect(rows[1]).toHaveTextContent("wake.html")
		const mainWorkspace = screen
			.getAllByTestId("parallel-workspace-row")
			.find((row) => row.getAttribute("data-workspace-path") === "/home/user/my-project")
		expect(mainWorkspace).toBeTruthy()
		expect(htmlFolders[0]!.compareDocumentPosition(mainWorkspace!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
		fireEvent.click(rows[1]!)
		expect(vscode.postMessage).toHaveBeenCalledWith({
			type: "openHtmlApp",
			text: "/home/user/other/wake.html",
		})
		fireEvent.click(screen.getAllByTestId("parallel-rail-html-apps-toggle")[1]!)
		expect(screen.getAllByTestId("parallel-rail-html-app")).toHaveLength(1)
		expect(screen.getByTestId("parallel-rail-html-app")).toHaveTextContent("dashboard.html")
	})

	test("lists html files under the longest folder they live in even if folderPath mismatches", () => {
		render(
			<ParallelRail
				sessions={[]}
				workspaces={[makeWorkspace()]}
				folders={[makeFolder()]}
				conversations={[]}
				currentFolderPath="/home/user/my-project"
				htmlApps={[
					{
						path: "/home/user/my-project/apps/panel.html",
						name: "panel.html",
						folderPath: "/home/user",
					},
				]}
				onSelect={onSelect}
			/>,
		)
		expect(screen.getByTestId("parallel-rail-html-app")).toHaveTextContent("panel.html")
	})

	test("shows unmatched html files under the current folder", () => {
		render(
			<ParallelRail
				sessions={[]}
				workspaces={[makeWorkspace()]}
				folders={[makeFolder()]}
				conversations={[]}
				currentFolderPath="/home/user/my-project"
				htmlApps={[
					{
						path: "/tmp/other/index.html",
						name: "index.html",
						folderPath: "/tmp/other",
					},
				]}
				onSelect={onSelect}
			/>,
		)
		expect(screen.getByTestId("parallel-rail-html-app")).toHaveTextContent("index.html")
	})

	test("clicking the header + starts a new conversation in the current folder", () => {
		render(<ParallelRail sessions={[]} workspaces={[]} folders={[]} conversations={[]} onSelect={onSelect} />)
		fireEvent.click(screen.getByTestId("parallel-new-conversation"))
		expect(vscode.postMessage).toHaveBeenCalledWith({ type: "parallel.newConversation" })
	})

	test("nests workspaces under folders and conversations under workspaces", () => {
		render(
			<ParallelRail
				sessions={[makeSession()]}
				workspaces={[makeWorkspace()]}
				folders={[makeFolder()]}
				conversations={[
					makeConversation(),
					makeConversation({
						id: "cv-2",
						workspacePath: "/home/user/my-project/.kilocode/worktrees/refactor-auth",
						title: "Auth work",
					}),
					makeConversation({
						id: "cv-sa",
						sessionId: "sa-1",
						workspacePath: "/home/user/my-project/.kilocode/worktrees/refactor-auth",
						title: "impl-x",
					}),
				]}
				onSelect={onSelect}
			/>,
		)

		expect(screen.queryByTestId("parallel-rail-session")).not.toBeInTheDocument()
		expect(screen.getByText("impl-x")).toBeInTheDocument()
		expect(screen.getAllByTestId("parallel-rail-folder")).toHaveLength(1)
		expect(screen.queryByTestId("parallel-rail-folder")?.getAttribute("data-kind")).toBe("main")
		const workspaces = screen.getAllByTestId("parallel-rail-workspace")
		expect(workspaces).toHaveLength(2)
		expect(workspaces[0]).toHaveAttribute("data-workspace", "main")
		expect(workspaces[1]).toHaveAttribute("data-workspace", "refactor-auth")
		expect(screen.getByText("Fix the login bug")).toBeInTheDocument()
		expect(screen.getByText("Auth work")).toBeInTheDocument()
	})

	test("renders a dependency session under its parent conversation workspace", () => {
		const dependency = makeSession({
			sessionId: "dependency-session",
			taskId: "dependency-task",
			parentTaskId: "task-1",
			label: "Dependency agent",
			status: "running",
			workspaceName: "refactor-auth",
			workspacePath: "/home/user/my-project/.kilocode/worktrees/refactor-auth",
		})

		render(
			<ParallelRail
				sessions={[dependency]}
				workspaces={[makeWorkspace()]}
				folders={[makeFolder()]}
				conversations={[makeConversation()]}
				onSelect={onSelect}
			/>,
		)

		expect(screen.getByTestId("parallel-session-row")).toBeInTheDocument()
		expect(screen.getByRole("button", { name: "Dependency agent" })).toHaveAttribute("data-running", "true")
		expect(screen.getByTestId("parallel-session-running")).toBeInTheDocument()
	})

	test("switches the dependency action from stop to resume after the cancelled status broadcast", () => {
		const dependency = makeSession({
			sessionId: "dependency-session",
			taskId: "dependency-task",
			parentTaskId: "task-1",
			label: "Dependency agent",
			status: "running",
		})
		const view = render(
			<ParallelRail
				sessions={[dependency]}
				workspaces={[makeWorkspace()]}
				folders={[makeFolder()]}
				conversations={[makeConversation()]}
				onSelect={onSelect}
			/>,
		)

		fireEvent.click(screen.getByTestId("parallel-session-stop"))
		expect(vscode.postMessage).toHaveBeenCalledWith({
			type: "parallelSession.stop",
			text: "dependency-session",
		})

		view.rerender(
			<ParallelRail
				sessions={[{ ...dependency, status: "cancelled" }]}
				workspaces={[makeWorkspace()]}
				folders={[makeFolder()]}
				conversations={[makeConversation()]}
				onSelect={onSelect}
			/>,
		)

		expect(screen.queryByTestId("parallel-session-stop")).not.toBeInTheDocument()
		fireEvent.click(screen.getByTestId("parallel-session-resume"))
		expect(vscode.postMessage).toHaveBeenLastCalledWith({
			type: "parallelSession.resume",
			text: "dependency-session",
		})
	})

	test("shows resume for a cancelled dependency session", () => {
		const dependency = makeSession({
			sessionId: "dependency-session",
			taskId: "dependency-task",
			parentTaskId: "task-1",
			label: "Dependency agent",
			status: "cancelled",
		})
		render(
			<ParallelRail
				sessions={[dependency]}
				workspaces={[makeWorkspace()]}
				folders={[makeFolder()]}
				conversations={[makeConversation()]}
				onSelect={onSelect}
			/>,
		)

		expect(screen.getByTestId("parallel-session-resume")).toBeInTheDocument()
		fireEvent.click(screen.getByTestId("parallel-session-resume"))
		expect(vscode.postMessage).toHaveBeenCalledWith({
			type: "parallelSession.resume",
			text: "dependency-session",
		})
	})
	test("does not render an unbound live session as a duplicate row", () => {
		render(
			<ParallelRail
				sessions={[
					makeSession({
						sessionId: "sa-orphan",
						taskId: "sa-orphan",
						label: "orphan-ws",
						workspaceName: "refactor-auth",
						workspacePath: "/home/user/my-project/.kilocode/worktrees/refactor-auth",
					}),
				]}
				workspaces={[makeWorkspace()]}
				folders={[makeFolder()]}
				conversations={[]}
				onSelect={onSelect}
			/>,
		)
		expect(screen.queryByTestId("parallel-rail-session")).not.toBeInTheDocument()
		expect(screen.queryByText("orphan-ws")).not.toBeInTheDocument()
	})

	test("shows a visible resume action on a cancelled conversation", () => {
		render(
			<ParallelRail
				sessions={[makeSession({ sessionId: "sa-paused", taskId: "sa-paused", status: "cancelled" })]}
				workspaces={[]}
				folders={[makeFolder()]}
				conversations={[makeConversation({ id: "cv-paused", sessionId: "sa-paused", title: "paused child" })]}
				onSelect={onSelect}
			/>,
		)
		const resume = screen.getByTestId("parallel-conversation-resume")
		expect(resume).toBeInTheDocument()
		expect(screen.getByTestId("parallel-rail-conversation")).toHaveAttribute("data-cancelled", "true")
		fireEvent.click(resume)
		expect(vscode.postMessage).toHaveBeenCalledWith({ type: "parallelSession.resume", text: "sa-paused" })
	})

	test("reserves title padding only when hover or cancelled buttons occupy the row", () => {
		const idle = render(
			<ParallelRail
				sessions={[]}
				workspaces={[]}
				folders={[makeFolder()]}
				conversations={[makeConversation({ title: "idle chat that should fill the row" })]}
				onSelect={onSelect}
			/>,
		)
		const idleRow = screen.getByTestId("parallel-rail-conversation")
		expect(idleRow.className.split(/\s+/)).toContain("group-hover:pr-14")
		expect(idleRow.className.split(/\s+/)).not.toContain("pr-14")
		idle.unmount()

		render(
			<ParallelRail
				sessions={[makeSession({ sessionId: "sa-paused", taskId: "sa-paused", status: "cancelled" })]}
				workspaces={[]}
				folders={[makeFolder()]}
				conversations={[makeConversation({ id: "cv-paused", sessionId: "sa-paused", title: "paused child" })]}
				onSelect={onSelect}
			/>,
		)
		expect(screen.getByTestId("parallel-rail-conversation").className.split(/\s+/)).toContain("pr-14")
	})

	test("shows a running icon when the live session matches conversation.id without sessionId", () => {
		render(
			<ParallelRail
				sessions={[makeSession({ sessionId: "cv-root", taskId: "cv-root", status: "running" })]}
				workspaces={[]}
				folders={[makeFolder()]}
				conversations={[makeConversation({ id: "cv-root", sessionId: undefined, title: "root chat" })]}
				onSelect={onSelect}
			/>,
		)
		expect(screen.getByTestId("parallel-rail-conversation")).toHaveAttribute("data-running", "true")
	})

	// kilocode_change start: the running→completed transition spans two
	// broadcasts (sessions first, completedAt later). The green unread dot must
	// still appear, and exactly once even if the completed frame re-arrives.
	test("green unread dot survives the two-frame running→completed transition", async () => {
		const conversation = makeConversation({ id: "cv-race", sessionId: "task-race" })
		const view = render(
			<ParallelRail
				sessions={[makeSession({ sessionId: "task-race", taskId: "task-race", status: "running" })]}
				workspaces={[]}
				folders={[makeFolder()]}
				conversations={[conversation]}
				onSelect={onSelect}
			/>,
		)
		expect(screen.getByTestId("parallel-rail-conversation")).toHaveAttribute("data-running", "true")

		// Frame 2a: the running session disappears BEFORE completedAt is written.
		view.rerender(
			<ParallelRail
				sessions={[]}
				workspaces={[]}
				folders={[makeFolder()]}
				conversations={[conversation]}
				onSelect={onSelect}
			/>,
		)
		expect(screen.getByTestId("parallel-rail-conversation")).toHaveAttribute("data-running", "false")

		// Frame 2b: completedAt arrives in a later broadcast.
		view.rerender(
			<ParallelRail
				sessions={[]}
				workspaces={[]}
				folders={[makeFolder()]}
				conversations={[{ ...conversation, completedAt: 12345 }]}
				onSelect={onSelect}
			/>,
		)
		expect(screen.getByTestId("parallel-conversation-unread")).toBeInTheDocument()

		// Frame 2c: a duplicate completed frame must not double-notify, but the
		// dot stays until the conversation is opened.
		view.rerender(
			<ParallelRail
				sessions={[]}
				workspaces={[]}
				folders={[makeFolder()]}
				conversations={[{ ...conversation, completedAt: 12345 }]}
				onSelect={onSelect}
			/>,
		)
		expect(screen.getAllByTestId("parallel-conversation-unread")).toHaveLength(1)
	})
	// kilocode_change end

	test("folder chevron collapses workspaces; folder name starts a main-workspace conversation", () => {
		render(
			<ParallelRail
				sessions={[]}
				workspaces={[]}
				folders={[makeFolder()]}
				conversations={[makeConversation()]}
				onSelect={onSelect}
			/>,
		)
		expect(screen.getByText("Fix the login bug")).toBeInTheDocument()
		const chevron = screen.getByTestId("parallel-rail-folder")
		expect(chevron).toHaveAttribute("data-folder-path", "/home/user/my-project")
		expect(screen.getByTestId("parallel-rail-folder-name")).toHaveAttribute(
			"data-folder-path",
			"/home/user/my-project",
		)
		expect(chevron).toHaveAttribute("aria-expanded", "true")
		fireEvent.click(chevron)
		expect(chevron).toHaveAttribute("aria-expanded", "false")
		expect(screen.queryByText("Fix the login bug")).not.toBeInTheDocument()
		expect(onSelect).not.toHaveBeenCalled()
		expect(vscode.postMessage).not.toHaveBeenCalled()

		fireEvent.click(screen.getByTestId("parallel-rail-folder-name"))
		expect(vscode.postMessage).toHaveBeenCalledWith({
			type: "parallel.newConversation",
			values: { folderPath: "/home/user/my-project", workspacePath: "/home/user/my-project" },
		})
	})

	test("clicking a workspace title starts a conversation in that workspace", () => {
		render(
			<ParallelRail
				sessions={[]}
				workspaces={[makeWorkspace()]}
				folders={[makeFolder()]}
				conversations={[]}
				onSelect={onSelect}
			/>,
		)
		fireEvent.click(screen.getAllByTestId("parallel-rail-workspace")[1])
		expect(vscode.postMessage).toHaveBeenCalledWith({
			type: "parallel.newConversation",
			values: {
				folderPath: "/home/user/my-project",
				workspacePath: "/home/user/my-project/.kilocode/worktrees/refactor-auth",
			},
		})
	})

	test("clicking a workspace with an existing conversation opens that conversation", () => {
		render(
			<ParallelRail
				sessions={[]}
				workspaces={[makeWorkspace()]}
				folders={[makeFolder()]}
				conversations={[
					{
						...makeConversation(),
						id: "cv-sub",
						sessionId: "task-sub",
						workspacePath: "/home/user/my-project/.kilocode/worktrees/refactor-auth",
						title: "term-probe-a",
					},
				]}
				onSelect={onSelect}
			/>,
		)
		fireEvent.click(screen.getAllByTestId("parallel-rail-workspace")[1])
		expect(onSelect).toHaveBeenCalledWith("cv:cv-sub")
		expect(vscode.postMessage).not.toHaveBeenCalledWith(
			expect.objectContaining({ type: "parallel.newConversation" }),
		)
	})

	test("create-workspace icon lives on the folder row before archive", () => {
		render(
			<ParallelRail
				sessions={[]}
				workspaces={[]}
				folders={[makeFolder()]}
				conversations={[]}
				onSelect={onSelect}
			/>,
		)
		fireEvent.click(screen.getByTestId("parallel-folder-create-workspace"))
		fireEvent.change(screen.getByTestId("parallel-folder-create-workspace-input"), {
			target: { value: "feature-x" },
		})
		fireEvent.click(screen.getByTestId("parallel-folder-create-workspace-confirm"))
		expect(vscode.postMessage).toHaveBeenCalledWith({
			type: "parallel.createWorkspace",
			text: "feature-x",
			values: { folderPath: "/home/user/my-project" },
		})
	})

	test("workspace fork and delete post messages; delete asks for confirmation", () => {
		render(
			<ParallelRail
				sessions={[]}
				workspaces={[makeWorkspace()]}
				folders={[makeFolder()]}
				conversations={[]}
				onSelect={onSelect}
			/>,
		)
		const forks = screen.getAllByTestId("parallel-workspace-fork")
		expect(forks).toHaveLength(2)
		fireEvent.click(forks[1])
		expect(vscode.postMessage).toHaveBeenCalledWith({
			type: "parallel.forkWorkspace",
			text: "refactor-auth",
			values: { folderPath: "/home/user/my-project" },
		})
		expect(screen.getByTestId("parallel-workspace-delete")).toBeInTheDocument()
		fireEvent.click(screen.getByTestId("parallel-workspace-delete"))
		expect(vscode.postMessage).toHaveBeenCalledWith({
			type: "parallel.deleteWorkspace",
			text: "refactor-auth",
			values: { folderPath: "/home/user/my-project" },
		})
	})

	test("main workspace keeps fork, always-visible purge, and no trash", () => {
		render(
			<ParallelRail
				sessions={[]}
				workspaces={[makeWorkspace()]}
				folders={[makeFolder()]}
				conversations={[]}
				onSelect={onSelect}
			/>,
		)
		const forks = screen.getAllByTestId("parallel-workspace-fork")
		expect(forks).toHaveLength(2)
		fireEvent.click(forks[0])
		expect(vscode.postMessage).toHaveBeenCalledWith({
			type: "parallel.forkWorkspace",
			text: "main",
			values: { folderPath: "/home/user/my-project" },
		})
		const purge = screen.getByTestId("parallel-workspace-purge-non-main")
		expect(purge).toHaveAttribute("data-always-visible", "true")
		expect(purge.className).toMatch(/codicon-clear-all/)
		expect(purge.className).not.toMatch(/opacity-0/)
		expect(purge.className).not.toMatch(/group-hover:opacity-100/)
		expect(screen.queryByTestId("parallel-main-workspace-delete")).not.toBeInTheDocument()
		const mainRow = screen.getAllByTestId("parallel-rail-workspace")[0]
		expect(mainRow.parentElement?.querySelector(".codicon-trash")).toBeNull()
		fireEvent.click(purge)
		expect(vscode.postMessage).toHaveBeenCalledWith({
			type: "parallel.purgeNonMainWorkspaces",
			values: { folderPath: "/home/user/my-project" },
		})
		expect(vscode.postMessage).not.toHaveBeenCalledWith(
			expect.objectContaining({ type: "parallel.archiveFolder", text: "/home/user/my-project" }),
		)
		expect(screen.getAllByTestId("parallel-workspace-delete")).toHaveLength(1)
	})

	test("waiting parent uses a distinct marker from a running child", () => {
		render(
			<ParallelRail
				sessions={[
					makeSession({
						sessionId: "task-1",
						taskId: "task-1",
						parentTaskId: "task-1",
						waitingForChildren: true,
					}),
					makeSession({ parentTaskId: "task-1" }),
				]}
				workspaces={[]}
				folders={[makeFolder()]}
				conversations={[makeConversation()]}
				onSelect={onSelect}
			/>,
		)
		const parent = screen.getByTestId("parallel-rail-conversation")
		expect(parent).toHaveAttribute("data-waiting", "true")
		expect(parent).toHaveAttribute("data-running", "false")
		expect(screen.getByTestId("parallel-conversation-waiting")).toBeInTheDocument()
		expect(screen.queryByTestId("parallel-conversation-running")).not.toBeInTheDocument()
	})

	test("resumed parent stays running when its child is interrupted", () => {
		render(
			<ParallelRail
				sessions={[
					makeSession({
						sessionId: "task-1",
						taskId: "task-1",
						parentTaskId: "root",
						label: "parent",
					}),
					makeSession({ parentTaskId: "task-1", status: "cancelled" }),
				]}
				workspaces={[]}
				folders={[makeFolder()]}
				conversations={[makeConversation()]}
				onSelect={onSelect}
			/>,
		)
		const parent = screen.getByTestId("parallel-rail-conversation")
		expect(parent).toHaveAttribute("data-waiting", "false")
		expect(parent).toHaveAttribute("data-running", "true")
		expect(screen.getByTestId("parallel-conversation-running")).toBeInTheDocument()
		expect(screen.queryByTestId("parallel-conversation-waiting")).not.toBeInTheDocument()
	})

	test("parent session taskId matching a child still keeps the parent running", () => {
		render(
			<ParallelRail
				sessions={[
					makeSession({
						sessionId: "cv-1",
						taskId: "task-abc",
						parentTaskId: "root",
						label: "parent",
					}),
					makeSession({ parentTaskId: "task-abc" }),
				]}
				workspaces={[]}
				folders={[makeFolder()]}
				conversations={[makeConversation({ id: "cv-1", sessionId: "cv-1" })]}
				onSelect={onSelect}
			/>,
		)
		const parent = screen.getByTestId("parallel-rail-conversation")
		expect(parent).toHaveAttribute("data-waiting", "false")
		expect(parent).toHaveAttribute("data-running", "true")
		expect(screen.getByTestId("parallel-conversation-running")).toBeInTheDocument()
		expect(screen.queryByTestId("parallel-conversation-waiting")).not.toBeInTheDocument()
	})

	test("a live root task with parentTaskId equal to taskId stays running, not waiting", () => {
		render(
			<ParallelRail
				sessions={[
					makeSession({
						sessionId: "cv-1",
						taskId: "task-abc",
						parentTaskId: "task-abc",
						label: "root",
					}),
				]}
				workspaces={[]}
				folders={[makeFolder()]}
				conversations={[makeConversation({ id: "cv-1", sessionId: "cv-1" })]}
				onSelect={onSelect}
			/>,
		)
		const row = screen.getByTestId("parallel-rail-conversation")
		expect(row).toHaveAttribute("data-running", "true")
		expect(row).toHaveAttribute("data-waiting", "false")
		expect(screen.getByTestId("parallel-conversation-running")).toBeInTheDocument()
		expect(screen.queryByTestId("parallel-conversation-waiting")).not.toBeInTheDocument()
	})

	test("waiting nested parent matches a legacy root session on conversation.id", () => {
		render(
			<ParallelRail
				sessions={[
					makeSession({
						sessionId: "task-nested",
						taskId: "task-nested",
						parentTaskId: "cv-1",
						waitingForChildren: true,
						label: "nested parent",
					}),
					makeSession({ parentTaskId: "task-nested" }),
				]}
				workspaces={[]}
				folders={[makeFolder()]}
				conversations={[makeConversation({ id: "cv-1", sessionId: "cv-1" })]}
				onSelect={onSelect}
			/>,
		)
		const parent = screen.getByTestId("parallel-rail-conversation")
		expect(parent).toHaveAttribute("data-waiting", "true")
		expect(parent).toHaveAttribute("data-running", "false")
		expect(screen.getByTestId("parallel-conversation-waiting")).toBeInTheDocument()
		expect(screen.queryByTestId("parallel-conversation-running")).not.toBeInTheDocument()
	})

	test("a live root with stale parentTaskId equal to conversation.id stays running, not waiting", () => {
		render(
			<ParallelRail
				sessions={[
					makeSession({
						sessionId: "task-abc",
						taskId: "task-abc",
						parentTaskId: "cv-1",
						label: "root",
					}),
				]}
				workspaces={[]}
				folders={[makeFolder()]}
				conversations={[makeConversation({ id: "cv-1", sessionId: "cv-1" })]}
				onSelect={onSelect}
			/>,
		)
		const row = screen.getByTestId("parallel-rail-conversation")
		expect(row).toHaveAttribute("data-running", "true")
		expect(row).toHaveAttribute("data-waiting", "false")
		expect(screen.getByTestId("parallel-conversation-running")).toBeInTheDocument()
		expect(screen.queryByTestId("parallel-conversation-waiting")).not.toBeInTheDocument()
	})

	test("indents workspaces under folders and conversations under workspaces", () => {
		render(
			<ParallelRail
				sessions={[]}
				workspaces={[makeWorkspace()]}
				folders={[makeFolder()]}
				conversations={[
					makeConversation(),
					makeConversation({
						id: "cv-2",
						workspacePath: "/home/user/my-project/.kilocode/worktrees/refactor-auth",
						title: "Auth work",
					}),
				]}
				onSelect={onSelect}
			/>,
		)
		const workspaceRows = screen.getAllByTestId("parallel-workspace-row")
		expect(workspaceRows[0].querySelector(".pl-3")).toBeTruthy()
		expect(screen.getAllByTestId("parallel-conversation-row")[0].querySelector(".pl-16")).toBeTruthy()
	})

	test("keeps the active folder expanded and collapses inactive folders", () => {
		render(
			<ParallelRail
				sessions={[]}
				workspaces={[makeWorkspace()]}
				folders={[makeFolder(), makeFolder({ name: "other", path: "/home/user/other", createdAt: 0 })]}
				conversations={[
					makeConversation(),
					makeConversation({
						id: "cv-2",
						folderPath: "/home/user/other",
						workspacePath: "/home/user/other",
						title: "Other chat",
					}),
				]}
				activeConversationId="cv-1"
				onSelect={onSelect}
			/>,
		)

		expect(screen.getByText("Fix the login bug")).toBeInTheDocument()
		expect(screen.queryByText("Other chat")).not.toBeInTheDocument()
		const folderToggles = screen.getAllByTestId("parallel-rail-folder")
		expect(folderToggles[0]).toHaveAttribute("aria-expanded", "true")
		expect(folderToggles[1]).toHaveAttribute("aria-expanded", "false")
	})

	test("does not recollapse folders after the initial window open", () => {
		const { rerender } = render(
			<ParallelRail
				sessions={[]}
				workspaces={[]}
				folders={[makeFolder(), makeFolder({ name: "other", path: "/home/user/other", createdAt: 0 })]}
				conversations={[makeConversation()]}
				activeConversationId="cv-1"
				onSelect={onSelect}
			/>,
		)
		const otherToggle = screen.getAllByTestId("parallel-rail-folder")[1]
		fireEvent.click(otherToggle)
		expect(otherToggle).toHaveAttribute("aria-expanded", "true")

		rerender(
			<ParallelRail
				sessions={[]}
				workspaces={[]}
				folders={[makeFolder(), makeFolder({ name: "other", path: "/home/user/other", createdAt: 0 })]}
				conversations={[
					makeConversation(),
					makeConversation({
						id: "cv-new",
						folderPath: "/home/user/my-project",
						workspacePath: "/home/user/my-project",
						title: "New chat",
					}),
				]}
				activeConversationId="cv-new"
				onSelect={onSelect}
			/>,
		)
		expect(screen.getAllByTestId("parallel-rail-folder")[1]).toHaveAttribute("aria-expanded", "true")
		expect(screen.getByText("New chat")).toBeInTheDocument()
	})

	test("shows a running icon for live conversations and expands their folder", () => {
		render(
			<ParallelRail
				sessions={[makeSession({ sessionId: "task-2", taskId: "task-2", status: "running" })]}
				workspaces={[]}
				folders={[makeFolder(), makeFolder({ name: "other", path: "/home/user/other", createdAt: 0 })]}
				conversations={[
					makeConversation(),
					makeConversation({
						id: "cv-2",
						folderPath: "/home/user/other",
						workspacePath: "/home/user/other",
						sessionId: "task-2",
						title: "Other chat",
					}),
				]}
				activeConversationId="cv-1"
				onSelect={onSelect}
			/>,
		)
		const running = screen.getByText("Other chat").closest("[data-testid='parallel-rail-conversation']")
		expect(running).toHaveAttribute("data-running", "true")
		expect(screen.getByTestId("parallel-conversation-running")).toBeInTheDocument()
		expect(screen.getAllByTestId("parallel-rail-folder")[1]).toHaveAttribute("aria-expanded", "true")
	})

	test("shows an unread dot after a background conversation finishes with a green summary", () => {
		const { rerender } = render(
			<ParallelRail
				sessions={[makeSession({ sessionId: "task-2", taskId: "task-2", status: "running" })]}
				workspaces={[]}
				folders={[makeFolder()]}
				conversations={[
					makeConversation(),
					makeConversation({
						id: "cv-2",
						sessionId: "task-2",
						title: "Background chat",
						lastActiveAt: 2,
						lastViewedAt: 1,
					}),
				]}
				activeConversationId="cv-1"
				onSelect={onSelect}
			/>,
		)
		rerender(
			<ParallelRail
				sessions={[]}
				workspaces={[]}
				folders={[makeFolder()]}
				conversations={[
					makeConversation(),
					makeConversation({
						id: "cv-2",
						sessionId: "task-2",
						title: "Background chat",
						lastActiveAt: 2,
						completedAt: 3,
						lastViewedAt: 1,
					}),
				]}
				activeConversationId="cv-1"
				onSelect={onSelect}
			/>,
		)
		expect(screen.getByTestId("parallel-conversation-unread")).toBeInTheDocument()
	})

	test("shows an unread dot when a background conversation completes in a single frame", () => {
		render(
			<ParallelRail
				sessions={[]}
				workspaces={[]}
				folders={[makeFolder()]}
				conversations={[
					makeConversation(),
					makeConversation({
						id: "cv-2",
						sessionId: "task-2",
						title: "Background chat",
						lastActiveAt: 2,
						completedAt: 5,
						lastViewedAt: 2,
					}),
				]}
				activeConversationId="cv-1"
				onSelect={onSelect}
			/>,
		)
		expect(screen.getByTestId("parallel-conversation-unread")).toBeInTheDocument()
	})

	test("does not mark a historical completed conversation as unread after it was viewed", () => {
		render(
			<ParallelRail
				sessions={[]}
				workspaces={[]}
				folders={[makeFolder()]}
				conversations={[
					makeConversation(),
					makeConversation({
						id: "cv-2",
						sessionId: "task-2",
						title: "Old chat",
						lastActiveAt: 2,
						completedAt: 3,
						lastViewedAt: 4,
					}),
				]}
				activeConversationId="cv-1"
				onSelect={onSelect}
			/>,
		)
		expect(screen.queryByTestId("parallel-conversation-unread")).not.toBeInTheDocument()
	})

	test("does not keep a completed background conversation spinning when a stale running session remains", () => {
		render(
			<ParallelRail
				sessions={[makeSession({ sessionId: "task-2", taskId: "task-2", status: "completed" })]}
				workspaces={[]}
				folders={[makeFolder()]}
				conversations={[
					makeConversation(),
					makeConversation({
						id: "cv-2",
						sessionId: "task-2",
						title: "Background chat",
						lastActiveAt: 2,
						completedAt: 3,
					}),
				]}
				activeConversationId="cv-1"
				onSelect={onSelect}
			/>,
		)
		const row = screen.getByText("Background chat").closest("[data-testid='parallel-rail-conversation']")
		expect(row).toHaveAttribute("data-running", "false")
		expect(screen.queryByTestId("parallel-conversation-running")).not.toBeInTheDocument()
	})

	// kilocode_change: occupancy used to keep a settled subagent spinning
	// because the Task was still on clineStack. A green completedAt wins;
	// reopen must clear completedAt before the spinner can return.
	test("hides the running spinner when completedAt is set even if occupancy still says running", () => {
		render(
			<ParallelRail
				sessions={[makeSession({ sessionId: "task-2", taskId: "task-2", status: "running" })]}
				workspaces={[]}
				folders={[makeFolder()]}
				conversations={[
					makeConversation(),
					makeConversation({
						id: "cv-2",
						sessionId: "task-2",
						title: "Finished chat",
						lastActiveAt: 2,
						completedAt: 1,
					}),
				]}
				activeConversationId="cv-2"
				onSelect={onSelect}
			/>,
		)
		const row = screen.getByText("Finished chat").closest("[data-testid='parallel-rail-conversation']")
		expect(row).toHaveAttribute("data-running", "false")
		expect(screen.queryByTestId("parallel-conversation-running")).not.toBeInTheDocument()
	})
	// kilocode_change end

	test("expands a collapsed folder when its conversation becomes the focused one", () => {
		// kilocode_change: opening a task from history focuses a conversation that
		// lives inside a folder the startup collapse kept closed. The rail must
		// reveal it instead of leaving the focused conversation invisible.
		const newerFolder = makeFolder({ createdAt: 3 })
		const olderFolder = makeFolder({
			name: "other-project",
			path: "/home/user/other-project",
			createdAt: 1,
		})
		const historyConversation = makeConversation({
			id: "cv-2",
			title: "History task",
			sessionId: "task-2",
			folderPath: "/home/user/other-project",
			workspacePath: "/home/user/other-project",
		})
		const { rerender } = render(
			<ParallelRail
				sessions={[]}
				workspaces={[]}
				folders={[olderFolder, newerFolder]}
				conversations={[historyConversation]}
				onSelect={onSelect}
			/>,
		)
		// Startup collapse keeps only the newest folder open, so the older
		// folder's conversation is hidden before it is focused.
		expect(screen.queryByText("History task")).not.toBeInTheDocument()
		rerender(
			<ParallelRail
				sessions={[]}
				workspaces={[]}
				folders={[olderFolder, newerFolder]}
				conversations={[historyConversation]}
				activeConversationId="cv-2"
				onSelect={onSelect}
			/>,
		)
		const row = screen.getByText("History task").closest("[data-testid='parallel-rail-conversation']")
		expect(row).toHaveAttribute("data-active", "true")
	})

	test("does not show an unread dot on the focused conversation after it finishes", () => {
		const { rerender } = render(
			<ParallelRail
				sessions={[makeSession({ sessionId: "task-1", taskId: "task-1", status: "running" })]}
				workspaces={[]}
				folders={[makeFolder()]}
				conversations={[makeConversation({ sessionId: "task-1" })]}
				activeConversationId="cv-1"
				onSelect={onSelect}
			/>,
		)
		rerender(
			<ParallelRail
				sessions={[]}
				workspaces={[]}
				folders={[makeFolder()]}
				conversations={[makeConversation({ sessionId: "task-1", completedAt: 3, lastViewedAt: 1 })]}
				activeConversationId="cv-1"
				onSelect={onSelect}
			/>,
		)
		expect(screen.queryByTestId("parallel-conversation-unread")).not.toBeInTheDocument()
	})

	test("does not show an unread dot after leaving a completed conversation that was viewed", () => {
		render(
			<ParallelRail
				sessions={[]}
				workspaces={[]}
				folders={[makeFolder()]}
				conversations={[
					makeConversation({ sessionId: "task-1", completedAt: 3, lastViewedAt: 3 }),
					makeConversation({
						id: "cv-2",
						sessionId: "task-2",
						title: "Other chat",
						lastActiveAt: 4,
					}),
				]}
				activeConversationId="cv-2"
				onSelect={onSelect}
			/>,
		)
		expect(screen.queryByTestId("parallel-conversation-unread")).not.toBeInTheDocument()
	})

	test("nests a conversation under a worktree even when the stored path has a trailing slash", () => {
		render(
			<ParallelRail
				sessions={[]}
				workspaces={[makeWorkspace()]}
				folders={[makeFolder()]}
				conversations={[
					makeConversation({
						id: "cv-slash",
						workspacePath: "/home/user/my-project/.kilocode/worktrees/refactor-auth/",
						title: "Slash work",
					}),
				]}
				onSelect={onSelect}
			/>,
		)
		expect(screen.getByText("Slash work")).toBeInTheDocument()
	})

	test("expands the current window folder even when another folder is newer", () => {
		render(
			<ParallelRail
				sessions={[]}
				workspaces={[]}
				folders={[
					makeFolder({ name: "other", path: "/home/user/other", createdAt: 99 }),
					makeFolder({ createdAt: 1 }),
				]}
				conversations={[
					makeConversation({
						id: "cv-2",
						folderPath: "/home/user/other",
						workspacePath: "/home/user/other",
						title: "Other chat",
					}),
					makeConversation(),
				]}
				currentFolderPath="/home/user/my-project"
				onSelect={onSelect}
			/>,
		)

		expect(screen.getByText("Fix the login bug")).toBeInTheDocument()
		expect(screen.queryByText("Other chat")).not.toBeInTheDocument()
		const folderToggles = screen.getAllByTestId("parallel-rail-folder")
		expect(folderToggles[0]).toHaveAttribute("aria-expanded", "false")
		expect(folderToggles[1]).toHaveAttribute("aria-expanded", "true")
	})

	test("nests conversations under their workspace and highlights the active one", () => {
		render(
			<ParallelRail
				sessions={[]}
				workspaces={[]}
				folders={[makeFolder()]}
				conversations={[
					makeConversation(),
					makeConversation({
						id: "cv-2",
						folderPath: "/home/user/my-project",
						workspacePath: "/home/user/my-project",
						title: undefined,
						sessionId: undefined,
					}),
				]}
				activeConversationId="cv-1"
				onSelect={onSelect}
			/>,
		)

		const conversationItems = screen.getAllByTestId("parallel-rail-conversation")
		expect(conversationItems).toHaveLength(2)
		expect(conversationItems[0]).toHaveAttribute("data-conversation-id", "cv-1")
		expect(conversationItems[0]).toHaveAttribute("data-session-id", "task-1")
		expect(conversationItems[1]).toHaveAttribute("data-conversation-id", "cv-2")
		expect(conversationItems[1]).toHaveAttribute("data-session-id", "")
		expect(conversationItems[0]).toHaveAttribute("data-active", "true")
		expect(conversationItems[1]).toHaveAttribute("data-active", "false")
		expect(screen.getByText("Fix the login bug")).toBeInTheDocument()
		expect(screen.getByText("chat:parallel.newChat")).toBeInTheDocument()

		fireEvent.click(conversationItems[0])
		expect(onSelect).toHaveBeenCalledWith("cv:cv-1")
	})

	test("hover archive/rename/fork actions post the matching messages", () => {
		render(
			<ParallelRail
				sessions={[]}
				workspaces={[]}
				folders={[makeFolder()]}
				conversations={[makeConversation()]}
				onSelect={onSelect}
			/>,
		)

		fireEvent.click(screen.getByTestId("parallel-conversation-archive"))
		expect(vscode.postMessage).toHaveBeenCalledWith({
			type: "parallel.archiveConversation",
			text: "cv-1",
			archived: true,
		})

		fireEvent.click(screen.getByTestId("parallel-conversation-fork"))
		expect(vscode.postMessage).toHaveBeenCalledWith({ type: "parallel.forkConversation", text: "cv-1" })

		fireEvent.click(screen.getByTestId("parallel-folder-archive"))
		expect(vscode.postMessage).toHaveBeenCalledWith({
			type: "parallel.archiveFolder",
			text: "/home/user/my-project",
			archived: true,
		})
	})

	test("archived folders and conversations live in a collapsed archive section", () => {
		render(
			<ParallelRail
				sessions={[]}
				workspaces={[]}
				folders={[makeFolder({ archivedAt: 10 })]}
				conversations={[makeConversation({ archivedAt: 11 })]}
				onSelect={onSelect}
			/>,
		)

		expect(screen.queryByTestId("parallel-rail-folder")).not.toBeInTheDocument()
		expect(screen.queryByTestId("parallel-rail-conversation")).not.toBeInTheDocument()
		expect(screen.getByTestId("parallel-archived-toggle")).toBeInTheDocument()

		fireEvent.click(screen.getByTestId("parallel-archived-toggle"))
		expect(screen.getByTestId("parallel-archived-folder")).toBeInTheDocument()
		expect(screen.getByTestId("parallel-archived-conversation")).toBeInTheDocument()

		fireEvent.click(screen.getByTestId("parallel-archived-folder-unarchive"))
		expect(vscode.postMessage).toHaveBeenCalledWith({
			type: "parallel.archiveFolder",
			text: "/home/user/my-project",
			archived: false,
		})
	})

	test("lists live background commands above folders and posts abort with taskId", () => {
		render(
			<ParallelRail
				sessions={[]}
				workspaces={[]}
				folders={[makeFolder()]}
				conversations={[]}
				activeCommands={[
					{
						taskId: "task-bg",
						executionId: "exec-1",
						command: "bash EXTRA/bash/keep_sleep.sh",
						cmdline: "bash EXTRA/bash/keep_sleep.sh",
						purpose: "Keep sleep on the rail",
						pid: 4242,
					},
				]}
				onSelect={onSelect}
			/>,
		)

		const row = screen.getByTestId("parallel-active-command")
		expect(screen.getByTestId("parallel-command-script")).toHaveTextContent("EXTRA/bash/keep_sleep.sh")
		expect(screen.getByTestId("parallel-command-script")).toHaveTextContent("pid=4242")
		expect(screen.getByTestId("parallel-command-purpose")).toHaveTextContent("Keep sleep on the rail")
		expect(row).not.toHaveTextContent("exec-1")
		expect(row.querySelector("[title]")).toBeNull()
		const commands = screen.getByTestId("parallel-background-commands")
		const folderActions = screen.getByTestId("parallel-rail-folder-actions")
		expect(commands.compareDocumentPosition(folderActions) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
		fireEvent.click(screen.getByTestId("parallel-kill-command"))
		expect(vscode.postMessage).toHaveBeenCalledWith({
			type: "terminalOperation",
			terminalOperation: "abort",
			taskId: "task-bg",
			executionId: "exec-1",
		})
	})

	test("shows home-skill scripts as ~ relative paths with pid", () => {
		render(
			<ParallelRail
				sessions={[]}
				workspaces={[]}
				folders={[makeFolder()]}
				conversations={[]}
				activeCommands={[
					{
						taskId: "task-wake",
						executionId: "exec-wake",
						command: "python3 /home/kurz/.deeptask/skills/deeptask-self-wake/scripts/self_wake.py start",
						cmdline: "python3 /home/kurz/.deeptask/skills/deeptask-self-wake/scripts/self_wake.py start",
						purpose: "入轨开窗发送钩子",
						pid: 3039825,
					},
				]}
				onSelect={onSelect}
			/>,
		)

		expect(screen.getByTestId("parallel-command-script")).toHaveTextContent(
			"~/.deeptask/skills/deeptask-self-wake/scripts/self_wake.py",
		)
		expect(screen.getByTestId("parallel-command-script")).toHaveTextContent("pid=3039825")
		expect(screen.getByTestId("parallel-command-purpose")).toHaveTextContent("入轨开窗发送钩子")
		expect(screen.getByTestId("parallel-command-script").textContent).not.toBe("self_wake.py pid=3039825")
	})

	test("keeps original script path when live cmdline is a daemon child", () => {
		render(
			<ParallelRail
				sessions={[]}
				workspaces={[]}
				folders={[makeFolder()]}
				conversations={[]}
				activeCommands={[
					{
						taskId: "task-wake",
						executionId: "exec-wake",
						command: "python3 /home/kurz/.deeptask/skills/deeptask-self-wake/scripts/self_wake.py start",
						cmdline: "/usr/share/codium/codium --reuse-window",
						purpose: "关窗冷启动钩子入轨",
						pid: 3716929,
					},
				]}
				onSelect={onSelect}
			/>,
		)

		expect(screen.getByTestId("parallel-command-script")).toHaveTextContent(
			"~/.deeptask/skills/deeptask-self-wake/scripts/self_wake.py",
		)
		expect(screen.getByTestId("parallel-command-script")).not.toHaveTextContent("--reuse-window")
		expect(screen.getByTestId("parallel-command-purpose")).toHaveTextContent("关窗冷启动钩子入轨")
	})

	test("keeps conversation and folder titles on one truncated line", () => {
		render(
			<ParallelRail
				sessions={[]}
				workspaces={[]}
				folders={[makeFolder({ name: "a-very-long-folder-name-that-must-ellipsis" })]}
				conversations={[
					makeConversation({
						title: "核对取消停住、左栏 hover padding、相对路径加 pid 与 purpose 气泡",
					}),
				]}
				onSelect={onSelect}
			/>,
		)

		const title = screen.getByTestId("parallel-rail-conversation").querySelector("span.truncate")
		expect(title).toHaveClass("truncate", "min-w-0", "flex-1", "whitespace-nowrap")
		expect(screen.getByTestId("parallel-conversation-row")).toHaveClass("w-full", "min-w-0")
		const folderTitle = screen.getByTestId("parallel-rail-folder-name").querySelector("span.truncate")
		expect(folderTitle).toHaveClass("truncate", "min-w-0", "flex-1", "whitespace-nowrap")
	})

	test("keeps the background command heading visible when none are running", () => {
		render(
			<ParallelRail
				sessions={[]}
				workspaces={[]}
				folders={[makeFolder()]}
				conversations={[]}
				onSelect={onSelect}
			/>,
		)
		expect(screen.getByTestId("parallel-background-commands")).toBeInTheDocument()
		expect(screen.getByTestId("parallel-no-active-commands")).toBeInTheDocument()
		expect(screen.queryByTestId("parallel-active-command")).not.toBeInTheDocument()
		expect(screen.queryByTestId("parallel-kill-command")).not.toBeInTheDocument()
	})
})
