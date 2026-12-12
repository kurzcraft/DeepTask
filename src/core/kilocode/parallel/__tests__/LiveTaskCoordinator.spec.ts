import * as fs from "fs"
import * as os from "os"
import * as path from "path"

import { LiveTaskCoordinator } from "../LiveTaskCoordinator"

describe("LiveTaskCoordinator", () => {
	let storageDir: string

	beforeEach(async () => {
		storageDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "deeptask-live-"))
	})

	afterEach(async () => {
		await fs.promises.rm(storageDir, { recursive: true, force: true })
	})

	test("a second window sees the first window's live task as occupancy", async () => {
		const first = new LiveTaskCoordinator({ storageDir, windowId: "win-a", heartbeatMs: 50_000, staleMs: 8_000 })
		await first.upsertTask({
			taskId: "task-1",
			cwd: "/repo",
			conversationId: "cv-1",
			abort: false,
			abandoned: false,
			isActivelyRunning: true,
		})

		const second = new LiveTaskCoordinator({ storageDir, windowId: "win-b", heartbeatMs: 50_000, staleMs: 8_000 })
		expect(second.isLiveElsewhere("task-1")).toBe(true)
		expect(second.listRemoteTasks().map((task) => task.taskId)).toEqual(["task-1"])
		expect(second.hasAnyLiveTasks()).toBe(true)
		await second.dispose()
		await first.dispose()
	})

	test("disposing a window removes its live tasks so inference can stop", async () => {
		const first = new LiveTaskCoordinator({ storageDir, windowId: "win-a", heartbeatMs: 50_000, staleMs: 8_000 })
		await first.upsertTask({
			taskId: "task-1",
			cwd: "/repo",
			abort: false,
			abandoned: false,
			isActivelyRunning: true,
		})
		await first.dispose()

		const leftover = new LiveTaskCoordinator({ storageDir, windowId: "win-b", heartbeatMs: 50_000, staleMs: 8_000 })
		expect(leftover.hasAnyLiveTasks()).toBe(false)
		await leftover.dispose()
	})

	test("a mirror window can stop watching without deleting the owner's live task", async () => {
		const owner = new LiveTaskCoordinator({ storageDir, windowId: "win-a", heartbeatMs: 50_000, staleMs: 8_000 })
		await owner.upsertTask({
			taskId: "task-1",
			cwd: "/repo",
			abort: false,
			abandoned: false,
			isActivelyRunning: true,
		})

		const mirror = new LiveTaskCoordinator({ storageDir, windowId: "win-b", heartbeatMs: 50_000, staleMs: 8_000 })
		expect(mirror.isLiveElsewhere("task-1")).toBe(true)
		mirror.stopWatching()

		const leftover = new LiveTaskCoordinator({ storageDir, windowId: "win-c", heartbeatMs: 50_000, staleMs: 8_000 })
		expect(leftover.isLiveElsewhere("task-1")).toBe(true)
		expect(leftover.hasAnyLiveTasks()).toBe(true)
		await leftover.dispose()
		await owner.dispose()
	})

	test("a snapshot that omits isActivelyRunning is not listed as a live remote task", async () => {
		const owner = new LiveTaskCoordinator({ storageDir, windowId: "win-a", heartbeatMs: 50_000, staleMs: 8_000 })
		await owner.upsertTask({
			taskId: "task-legacy",
			cwd: "/media/kurz/aleber/vscode/deeptask",
			abort: false,
			abandoned: false,
		})

		const observer = new LiveTaskCoordinator({ storageDir, windowId: "win-b", heartbeatMs: 50_000, staleMs: 8_000 })
		expect(observer.listRemoteTasks()).toEqual([])
		expect(observer.isLiveElsewhere("task-legacy")).toBe(false)
		expect(observer.hasAnyLiveTasks()).toBe(false)
		await observer.dispose()
		await owner.dispose()
	})

	// kilocode_change start: a settled task snapshot must not leak as "running"
	// into other windows (ghost spinning folders in newly opened windows).
	test("a snapshot marked isActivelyRunning=false is not listed as a live remote task", async () => {
		const owner = new LiveTaskCoordinator({ storageDir, windowId: "win-a", heartbeatMs: 50_000, staleMs: 8_000 })
		await owner.upsertTask({
			taskId: "task-settled",
			cwd: "/repo",
			abort: false,
			abandoned: false,
			isActivelyRunning: false,
		})
		await owner.upsertTask({
			taskId: "task-live",
			cwd: "/repo",
			abort: false,
			abandoned: false,
			isActivelyRunning: true,
		})

		const observer = new LiveTaskCoordinator({ storageDir, windowId: "win-b", heartbeatMs: 50_000, staleMs: 8_000 })
		expect(observer.listRemoteTasks().map((task) => task.taskId)).toEqual(["task-live"])
		expect(observer.isLiveElsewhere("task-settled")).toBe(false)
		await observer.dispose()
		await owner.dispose()
	})

	test("removing a settled task clears it from the shared file", async () => {
		const owner = new LiveTaskCoordinator({ storageDir, windowId: "win-a", heartbeatMs: 50_000, staleMs: 8_000 })
		await owner.upsertTask({
			taskId: "task-1",
			cwd: "/repo",
			abort: false,
			abandoned: false,
			isActivelyRunning: true,
		})
		await owner.removeTask("task-1")

		const observer = new LiveTaskCoordinator({ storageDir, windowId: "win-b", heartbeatMs: 50_000, staleMs: 8_000 })
		expect(observer.listRemoteTasks()).toEqual([])
		await observer.dispose()
		await owner.dispose()
	})

	test("a same-pid leftover snapshot from a disposed window does not block resume", async () => {
		const leftoverPath = path.join(storageDir, "parallel-live-tasks.json")
		await fs.promises.writeFile(
			leftoverPath,
			JSON.stringify({
				windows: [
					{
						windowId: "ghost-reload",
						pid: process.pid,
						updatedAt: Date.now(),
						tasks: [
							{
								taskId: "task-1",
								cwd: "/repo",
								abort: false,
								abandoned: false,
								isActivelyRunning: true,
								updatedAt: Date.now(),
							},
						],
					},
				],
			}),
		)

		const next = new LiveTaskCoordinator({
			storageDir,
			windowId: "win-reloaded",
			heartbeatMs: 50_000,
			staleMs: 8_000,
		})
		expect(next.isLiveElsewhere("task-1")).toBe(false)
		expect(next.listRemoteTasks()).toEqual([])
		await next.dispose()
	})

	test("a dead-pid snapshot is not live elsewhere", async () => {
		const leftoverPath = path.join(storageDir, "parallel-live-tasks.json")
		await fs.promises.writeFile(
			leftoverPath,
			JSON.stringify({
				windows: [
					{
						windowId: "dead-host",
						pid: 999_999_999,
						updatedAt: Date.now(),
						tasks: [
							{
								taskId: "task-1",
								cwd: "/repo",
								abort: false,
								abandoned: false,
								isActivelyRunning: true,
								updatedAt: Date.now(),
							},
						],
					},
				],
			}),
		)

		const observer = new LiveTaskCoordinator({
			storageDir,
			windowId: "win-b",
			heartbeatMs: 50_000,
			staleMs: 8_000,
		})
		expect(observer.isLiveElsewhere("task-1")).toBe(false)
		await observer.dispose()
	})
	// kilocode_change end
})
