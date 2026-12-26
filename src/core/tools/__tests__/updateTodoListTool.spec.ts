import { describe, it, expect, vi } from "vitest"
import { parseMarkdownChecklist, restoreTodoListForTask, updateTodoListTool } from "../UpdateTodoListTool"
import { TodoItem } from "@roo-code/types"
import { Task } from "../../task/Task"

describe("bindTaskProgressTool", () => {
	const actionableTodos: TodoItem[] = [
		{ id: "1", content: "修复反馈路由", status: "in_progress" },
		{ id: "2", content: "验证新任务响应", status: "pending" },
	]

	it("rejects an all-completed bound checklist during a new feedback work turn", async () => {
		const pushToolResult = vi.fn()
		const task = {
			consecutiveMistakeCount: 0,
			recordToolError: vi.fn(),
			didToolFailInCurrentTurn: false,
			bindTaskProgressFile: vi.fn().mockResolvedValue([
				{ id: "1", content: "研究问题本质", status: "completed" },
				{ id: "2", content: "汇总安装位置、skill 内容和测试结论", status: "completed" },
			]),
			shouldRequireProgressListExpansion: vi.fn().mockReturnValue(true),
			hasActionableProgressListForContinuation: vi.fn().mockReturnValue(false),
			markProgressListExpandedForContinuation: vi.fn(),
		} as unknown as Task

		await updateTodoListTool.execute({}, task, {
			askApproval: vi.fn().mockResolvedValue(true),
			handleError: vi.fn(),
			pushToolResult,
			removeClosingTag: vi.fn(),
			toolProtocol: "xml",
		})

		expect(task.bindTaskProgressFile).toHaveBeenCalledWith(undefined)
		expect(task.markProgressListExpandedForContinuation).not.toHaveBeenCalled()
		expect(pushToolResult).toHaveBeenCalledWith(expect.stringContaining("new user work turn"))
		expect(pushToolResult).toHaveBeenCalledWith(expect.stringContaining("call bind_task_progress"))
	})

	it("returns a model-visible binding error without updating native state", async () => {
		const pushToolResult = vi.fn()
		const handleError = vi.fn()
		const task = {
			consecutiveMistakeCount: 0,
			recordToolError: vi.fn(),
			didToolFailInCurrentTurn: false,
			bindTaskProgressFile: vi
				.fn()
				.mockRejectedValue(new Error("No verified task progress file for host task host-1")),
			shouldRequireProgressListExpansion: vi.fn().mockReturnValue(false),
			hasActionableProgressListForContinuation: vi.fn().mockReturnValue(true),
			markProgressListExpandedForContinuation: vi.fn(),
		} as unknown as Task

		await updateTodoListTool.execute({}, task, {
			askApproval: vi.fn().mockResolvedValue(true),
			handleError,
			pushToolResult,
			removeClosingTag: vi.fn(),
			toolProtocol: "xml",
		})

		expect(pushToolResult).toHaveBeenCalledWith(
			expect.stringContaining("Task progress binding failed: No verified task progress file"),
		)
		expect(task.recordToolError).toHaveBeenCalledWith("bind_task_progress")
		expect(task.didToolFailInCurrentTurn).toBe(true)
		expect(task.markProgressListExpandedForContinuation).not.toHaveBeenCalled()
		expect(handleError).not.toHaveBeenCalled()
	})

	it("binds the current EXTRA/task file once and projects native todos from that file", async () => {
		const pushToolResult = vi.fn()
		const postStateToWebview = vi.fn().mockResolvedValue(undefined)
		const task = {
			consecutiveMistakeCount: 0,
			recordToolError: vi.fn(),
			didToolFailInCurrentTurn: false,
			providerRef: { deref: () => ({ postStateToWebview }) },
			todoList: [{ id: "old", content: "previous native state", status: "completed" }],
			bindTaskProgressFile: vi.fn().mockResolvedValue(actionableTodos),
			syncTaskProgressWithTodoList: vi.fn().mockImplementation(async (todos: TodoItem[]) => {
				expect((task as any).todoList).toEqual([
					{ id: "old", content: "previous native state", status: "completed" },
				])
				expect(todos).toEqual(actionableTodos)
				return todos
			}),
			shouldRequireProgressListExpansion: vi.fn().mockReturnValue(true),
			hasActionableProgressListForContinuation: vi.fn().mockReturnValue(true),
			markProgressListExpandedForContinuation: vi.fn(),
			ask: undefined,
		} as unknown as Task

		await updateTodoListTool.execute({}, task, {
			askApproval: vi.fn().mockResolvedValue(true),
			handleError: vi.fn(),
			pushToolResult,
			removeClosingTag: vi.fn(),
			toolProtocol: "xml",
		})

		expect(task.bindTaskProgressFile).toHaveBeenCalledWith(undefined)
		expect(task.syncTaskProgressWithTodoList).toHaveBeenCalledOnce()
		expect(task.markProgressListExpandedForContinuation).toHaveBeenCalled()
		expect(postStateToWebview).toHaveBeenCalledOnce()
		expect(pushToolResult).toHaveBeenCalledWith(expect.stringContaining("Native todos now follow"))
		expect(pushToolResult).toHaveBeenCalledWith(expect.stringContaining("rebind a different root or light file"))
	})

	it("rebinds native todos to a different light file in a multi-file checklist", async () => {
		const pushToolResult = vi.fn()
		const postStateToWebview = vi.fn().mockResolvedValue(undefined)
		const lightPath = "EXTRA/task/my-task/light-file.md"
		const task = {
			consecutiveMistakeCount: 0,
			recordToolError: vi.fn(),
			didToolFailInCurrentTurn: false,
			providerRef: { deref: () => ({ postStateToWebview }) },
			todoList: [],
			bindTaskProgressFile: vi.fn().mockResolvedValue(actionableTodos),
			syncTaskProgressWithTodoList: vi.fn().mockResolvedValue(actionableTodos),
			shouldRequireProgressListExpansion: vi.fn().mockReturnValue(false),
			hasActionableProgressListForContinuation: vi.fn().mockReturnValue(true),
			markProgressListExpandedForContinuation: vi.fn(),
			ask: undefined,
		} as unknown as Task

		await updateTodoListTool.execute({ path: lightPath }, task, {
			askApproval: vi.fn().mockResolvedValue(true),
			handleError: vi.fn(),
			pushToolResult,
			removeClosingTag: vi.fn(),
			toolProtocol: "xml",
		})

		expect(task.bindTaskProgressFile).toHaveBeenCalledWith(lightPath)
		expect(pushToolResult).toHaveBeenCalledWith(expect.stringContaining(lightPath))
	})

	it("treats strict-schema null and host-stringified null as keep-current binding", async () => {
		const pushToolResult = vi.fn()
		const postStateToWebview = vi.fn().mockResolvedValue(undefined)
		const makeTask = () =>
			({
				consecutiveMistakeCount: 0,
				recordToolError: vi.fn(),
				didToolFailInCurrentTurn: false,
				providerRef: { deref: () => ({ postStateToWebview }) },
				todoList: [],
				bindTaskProgressFile: vi.fn().mockResolvedValue(actionableTodos),
				syncTaskProgressWithTodoList: vi.fn().mockResolvedValue(actionableTodos),
				shouldRequireProgressListExpansion: vi.fn().mockReturnValue(false),
				hasActionableProgressListForContinuation: vi.fn().mockReturnValue(true),
				markProgressListExpandedForContinuation: vi.fn(),
				ask: undefined,
			}) as unknown as Task

		for (const path of [null, "null", "undefined", ""] as Array<string | null>) {
			const task = makeTask()
			await updateTodoListTool.execute({ path: path as string | undefined }, task, {
				askApproval: vi.fn().mockResolvedValue(true),
				handleError: vi.fn(),
				pushToolResult,
				removeClosingTag: vi.fn(),
				toolProtocol: "native",
			})
			expect(task.bindTaskProgressFile).toHaveBeenCalledWith(undefined)
		}

		expect(updateTodoListTool.parseLegacy({ path: "null" }).path).toBeUndefined()
		expect(updateTodoListTool.parseLegacy({ path: "EXTRA/task/root.md" }).path).toBe("EXTRA/task/root.md")
	})
})

describe("parseMarkdownChecklist", () => {
	describe("standard checkbox format (without dash prefix)", () => {
		it("should parse pending tasks", () => {
			const md = `[ ] Task 1
[ ] Task 2`
			const result = parseMarkdownChecklist(md)
			expect(result).toHaveLength(2)
			expect(result[0].content).toBe("Task 1")
			expect(result[0].status).toBe("pending")
			expect(result[1].content).toBe("Task 2")
			expect(result[1].status).toBe("pending")
		})

		it("should parse completed tasks with lowercase x", () => {
			const md = `[x] Completed task 1
[x] Completed task 2`
			const result = parseMarkdownChecklist(md)
			expect(result).toHaveLength(2)
			expect(result[0].content).toBe("Completed task 1")
			expect(result[0].status).toBe("completed")
			expect(result[1].content).toBe("Completed task 2")
			expect(result[1].status).toBe("completed")
		})

		it("should parse completed tasks with uppercase X", () => {
			const md = `[X] Completed task 1
[X] Completed task 2`
			const result = parseMarkdownChecklist(md)
			expect(result).toHaveLength(2)
			expect(result[0].content).toBe("Completed task 1")
			expect(result[0].status).toBe("completed")
			expect(result[1].content).toBe("Completed task 2")
			expect(result[1].status).toBe("completed")
		})

		it("should parse in-progress tasks with dash", () => {
			const md = `[-] In progress task 1
[-] In progress task 2`
			const result = parseMarkdownChecklist(md)
			expect(result).toHaveLength(2)
			expect(result[0].content).toBe("In progress task 1")
			expect(result[0].status).toBe("in_progress")
			expect(result[1].content).toBe("In progress task 2")
			expect(result[1].status).toBe("in_progress")
		})

		it("should parse in-progress tasks with tilde", () => {
			const md = `[~] In progress task 1
[~] In progress task 2`
			const result = parseMarkdownChecklist(md)
			expect(result).toHaveLength(2)
			expect(result[0].content).toBe("In progress task 1")
			expect(result[0].status).toBe("in_progress")
			expect(result[1].content).toBe("In progress task 2")
			expect(result[1].status).toBe("in_progress")
		})
	})

	describe("dash-prefixed checkbox format", () => {
		it("should parse pending tasks with dash prefix", () => {
			const md = `- [ ] Task 1
- [ ] Task 2`
			const result = parseMarkdownChecklist(md)
			expect(result).toHaveLength(2)
			expect(result[0].content).toBe("Task 1")
			expect(result[0].status).toBe("pending")
			expect(result[1].content).toBe("Task 2")
			expect(result[1].status).toBe("pending")
		})

		it("should parse completed tasks with dash prefix and lowercase x", () => {
			const md = `- [x] Completed task 1
- [x] Completed task 2`
			const result = parseMarkdownChecklist(md)
			expect(result).toHaveLength(2)
			expect(result[0].content).toBe("Completed task 1")
			expect(result[0].status).toBe("completed")
			expect(result[1].content).toBe("Completed task 2")
			expect(result[1].status).toBe("completed")
		})

		it("should parse completed tasks with dash prefix and uppercase X", () => {
			const md = `- [X] Completed task 1
- [X] Completed task 2`
			const result = parseMarkdownChecklist(md)
			expect(result).toHaveLength(2)
			expect(result[0].content).toBe("Completed task 1")
			expect(result[0].status).toBe("completed")
			expect(result[1].content).toBe("Completed task 2")
			expect(result[1].status).toBe("completed")
		})

		it("should parse in-progress tasks with dash prefix and dash marker", () => {
			const md = `- [-] In progress task 1
- [-] In progress task 2`
			const result = parseMarkdownChecklist(md)
			expect(result).toHaveLength(2)
			expect(result[0].content).toBe("In progress task 1")
			expect(result[0].status).toBe("in_progress")
			expect(result[1].content).toBe("In progress task 2")
			expect(result[1].status).toBe("in_progress")
		})

		it("preserves four-space checklist hierarchy as todo depth", () => {
			const md = ["- [-] Parent task", "    - [x] Child task", "        - [ ] Grandchild task"].join("\n")
			const result = parseMarkdownChecklist(md)

			expect(result).toMatchObject([
				{ content: "Parent task", status: "in_progress" },
				{ content: "Child task", status: "completed", depth: 1 },
				{ content: "Grandchild task", status: "pending", depth: 2 },
			])
			expect(result[0]).not.toHaveProperty("depth")
		})

		it("should parse in-progress tasks with dash prefix and tilde marker", () => {
			const md = `- [~] In progress task 1
- [~] In progress task 2`
			const result = parseMarkdownChecklist(md)
			expect(result).toHaveLength(2)
			expect(result[0].content).toBe("In progress task 1")
			expect(result[0].status).toBe("in_progress")
			expect(result[1].content).toBe("In progress task 2")
			expect(result[1].status).toBe("in_progress")
		})
	})

	describe("mixed formats", () => {
		it("should parse mixed formats correctly", () => {
			const md = `[ ] Task without dash
- [ ] Task with dash
[x] Completed without dash
- [X] Completed with dash
[-] In progress without dash
- [~] In progress with dash`
			const result = parseMarkdownChecklist(md)
			expect(result).toHaveLength(6)

			expect(result[0].content).toBe("Task without dash")
			expect(result[0].status).toBe("pending")

			expect(result[1].content).toBe("Task with dash")
			expect(result[1].status).toBe("pending")

			expect(result[2].content).toBe("Completed without dash")
			expect(result[2].status).toBe("completed")

			expect(result[3].content).toBe("Completed with dash")
			expect(result[3].status).toBe("completed")

			expect(result[4].content).toBe("In progress without dash")
			expect(result[4].status).toBe("in_progress")

			expect(result[5].content).toBe("In progress with dash")
			expect(result[5].status).toBe("in_progress")
		})
	})

	describe("edge cases", () => {
		it("should handle empty strings", () => {
			const result = parseMarkdownChecklist("")
			expect(result).toEqual([])
		})

		it("should handle non-string input", () => {
			const result = parseMarkdownChecklist(null as any)
			expect(result).toEqual([])
		})

		it("should handle undefined input", () => {
			const result = parseMarkdownChecklist(undefined as any)
			expect(result).toEqual([])
		})

		it("should ignore non-checklist lines", () => {
			const md = `This is not a checklist
[ ] Valid task
Just some text
- Not a checklist item
- [x] Valid completed task
[not valid] Invalid format`
			const result = parseMarkdownChecklist(md)
			expect(result).toHaveLength(2)
			expect(result[0].content).toBe("Valid task")
			expect(result[0].status).toBe("pending")
			expect(result[1].content).toBe("Valid completed task")
			expect(result[1].status).toBe("completed")
		})

		it("should handle extra spaces", () => {
			const md = `  [ ]   Task with spaces  
-  [ ]  Task with dash and spaces
  [x]  Completed with spaces
-   [X]   Completed with dash and spaces`
			const result = parseMarkdownChecklist(md)
			expect(result).toHaveLength(4)
			expect(result[0].content).toBe("Task with spaces")
			expect(result[1].content).toBe("Task with dash and spaces")
			expect(result[2].content).toBe("Completed with spaces")
			expect(result[3].content).toBe("Completed with dash and spaces")
		})

		it("should handle Windows line endings", () => {
			const md = "[ ] Task 1\r\n- [x] Task 2\r\n[-] Task 3"
			const result = parseMarkdownChecklist(md)
			expect(result).toHaveLength(3)
			expect(result[0].content).toBe("Task 1")
			expect(result[0].status).toBe("pending")
			expect(result[1].content).toBe("Task 2")
			expect(result[1].status).toBe("completed")
			expect(result[2].content).toBe("Task 3")
			expect(result[2].status).toBe("in_progress")
		})
	})

	describe("ID generation", () => {
		it("should generate consistent IDs for the same content and status", () => {
			const md1 = `[ ] Task 1
[x] Task 2`
			const md2 = `[ ] Task 1
[x] Task 2`
			const result1 = parseMarkdownChecklist(md1)
			const result2 = parseMarkdownChecklist(md2)

			expect(result1[0].id).toBe(result2[0].id)
			expect(result1[1].id).toBe(result2[1].id)
		})

		it("should generate different IDs for different content", () => {
			const md = `[ ] Task 1
[ ] Task 2`
			const result = parseMarkdownChecklist(md)
			expect(result[0].id).not.toBe(result[1].id)
		})

		it("should generate different IDs for same content but different status", () => {
			const md = `[ ] Task 1
[x] Task 1`
			const result = parseMarkdownChecklist(md)
			expect(result[0].id).not.toBe(result[1].id)
		})

		it("should generate same IDs regardless of dash prefix", () => {
			const md1 = `[ ] Task 1`
			const md2 = `- [ ] Task 1`
			const result1 = parseMarkdownChecklist(md1)
			const result2 = parseMarkdownChecklist(md2)
			expect(result1[0].id).toBe(result2[0].id)
		})
	})

	describe("restoreTodoListForTask", () => {
		it("keeps the in-memory list when condensed messages no longer contain updateTodoList", () => {
			const existing: TodoItem[] = [
				{ id: "1", content: "keep me", status: "in_progress" },
				{ id: "2", content: "still pending", status: "pending" },
			]
			const cline = {
				todoList: existing,
				clineMessages: [{ type: "say", say: "text", text: "condensed summary", ts: 1 }],
			} as unknown as Task

			restoreTodoListForTask(cline)

			expect(cline.todoList).toEqual(existing)
		})

		it("replaces the in-memory list when messages still contain a later updateTodoList", () => {
			const existing: TodoItem[] = [{ id: "old", content: "stale", status: "pending" }]
			const next: TodoItem[] = [{ id: "new", content: "from transcript", status: "completed" }]
			const cline = {
				todoList: existing,
				clineMessages: [
					{
						type: "ask",
						ask: "tool",
						ts: 2,
						metadata: { tool: "updateTodoList", todos: next },
					},
				],
			} as unknown as Task

			restoreTodoListForTask(cline)

			expect(cline.todoList).toEqual(next)
		})
	})
})
