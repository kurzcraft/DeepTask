import * as fs from "fs"
import * as os from "os"
import * as path from "path"
import simpleGit from "simple-git"

import { WorkspaceRegistry } from "../WorkspaceRegistry"
import { WorkspaceService } from "../WorkspaceService"

async function makeTempRepo(): Promise<string> {
	const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "deeptask-ws-"))
	const git = simpleGit(dir)
	await git.init()
	await git.addConfig("user.email", "test@example.com")
	await git.addConfig("user.name", "Test")
	await fs.promises.writeFile(path.join(dir, "a.txt"), "line1\nline2\n")
	await git.add(".")
	await git.commit("initial")
	// Ensure the default branch resolves to what the service detects.
	const branch = await git.revparse(["--abbrev-ref", "HEAD"])
	if (branch.trim() !== "main") {
		await git.branch(["-m", branch.trim(), "main"])
	}
	return dir
}

describe("WorkspaceService", () => {
	let repo: string
	let registry: WorkspaceRegistry
	let service: WorkspaceService

	beforeEach(async () => {
		repo = await makeTempRepo()
		registry = new WorkspaceRegistry({
			get: async (key: string) => undefined,
			update: async () => undefined,
		})
		service = new WorkspaceService(repo, registry)
	})

	test("create registers a worktree on its own branch from the base", async () => {
		const ws = await service.create({ name: "feature x!", description: "do things" })
		expect(ws.name).toBe("feature-x")
		expect(ws.branch).toBe("deeptask/feature-x")
		expect(ws.baseBranch).toBe("main")
		expect(fs.existsSync(ws.path)).toBe(true)

		const git = simpleGit(ws.path)
		expect((await git.revparse(["--abbrev-ref", "HEAD"])).trim()).toBe("deeptask/feature-x")
		expect(fs.existsSync(path.join(ws.path, "a.txt"))).toBe(true)
		expect(ws.folderPath).toBe(repo)
	})

	test("create records the requested parent folderPath", async () => {
		const ws = await service.create({ name: "owned", folderPath: repo })
		expect(ws.folderPath).toBe(repo)
	})

	test("create keeps the requested name and only suffixes numeric collisions", async () => {
		const first = await service.create({ name: "new" })
		expect(first.name).toBe("new")
		expect(first.branch).toBe("deeptask/new")
		expect(first.path).toBe(path.join(repo, ".kilocode", "worktrees", "new"))

		const second = await service.create({ name: "new" })
		expect(second.name).toBe("new-2")
		expect(second.branch).toBe("deeptask/new-2")
		expect(second.path).toBe(path.join(repo, ".kilocode", "worktrees", "new-2"))
	})

	test("create initializes git in a non-git folder", async () => {
		const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "deeptask-nongit-"))
		await fs.promises.writeFile(path.join(dir, "notes.txt"), "hello\n")
		const localRegistry = new WorkspaceRegistry({
			get: async () => undefined,
			update: async () => undefined,
		})
		const localService = new WorkspaceService(dir, localRegistry)
		const ws = await localService.create({ name: "first", folderPath: dir })
		expect(ws.name).toBe("first")
		expect(ws.branch).toBe("deeptask/first")
		expect(fs.existsSync(path.join(dir, ".git"))).toBe(true)
		expect(fs.existsSync(path.join(ws.path, "notes.txt"))).toBe(true)
		expect((await simpleGit(ws.path).revparse(["--abbrev-ref", "HEAD"])).trim()).toBe("deeptask/first")
	})

	test("fork creates another worktree under the same folder", async () => {
		const source = await service.create({ name: "source", folderPath: repo })
		const forked = await service.fork(source.name)
		expect(forked.folderPath).toBe(repo)
		expect(forked.name).toContain("source-fork")
		expect(forked.path).not.toBe(source.path)
		expect(fs.existsSync(forked.path)).toBe(true)
	})

	test("deleteWorkspace removes the worktree and registry entry", async () => {
		const ws = await service.create({ name: "gone", folderPath: repo })
		expect(fs.existsSync(ws.path)).toBe(true)
		await service.deleteWorkspace(ws.name)
		expect(await registry.get(ws.name)).toBeUndefined()
		expect(fs.existsSync(ws.path)).toBe(false)
	})

	test("deleteWorkspace force-deletes a busy workspace", async () => {
		const ws = await service.create({ name: "busy-delete", folderPath: repo })
		await service.claim("busy-delete", "agent")
		await service.deleteWorkspace(ws.name)
		expect(await registry.get(ws.name)).toBeUndefined()
		expect(fs.existsSync(ws.path)).toBe(false)
	})

	test("hydrateFromDisk re-registers Deeptask worktrees missing from the registry", async () => {
		const ws = await service.create({ name: "persisted", folderPath: repo })
		expect(fs.existsSync(ws.path)).toBe(true)
		await registry.remove(ws.name)
		expect(await registry.get(ws.name)).toBeUndefined()

		const added = await service.hydrateFromDisk()
		expect(added.map((entry) => entry.name)).toContain("persisted")
		expect((await registry.get("persisted"))?.path).toBe(ws.path)
		expect((await registry.get("persisted"))?.folderPath).toBe(repo)
	})

	test("create branches from the currently checked-out branch, not origin/HEAD", async () => {
		const git = simpleGit(repo)
		await git.checkoutLocalBranch("feature/local")
		await fs.promises.writeFile(path.join(repo, "local.txt"), "from-local\n")
		await git.add(".")
		await git.commit("local work")

		const ws = await service.create({ name: "from-local" })
		expect(ws.baseBranch).toBe("feature/local")
		expect(ws.branch).toBe("deeptask/from-local")
		expect(fs.existsSync(path.join(ws.path, "local.txt"))).toBe(true)
		expect((await simpleGit(ws.path).revparse(["--abbrev-ref", "HEAD"])).trim()).toBe("deeptask/from-local")
	})

	test("merge lands workspace commits on the base branch without dirtying state", async () => {
		const ws = await service.create({ name: "changes" })
		await fs.promises.writeFile(path.join(ws.path, "b.txt"), "new file\n")
		// Leave changes uncommitted to exercise the auto-commit path.
		const result = await service.merge({ name: "changes" })
		expect(result.ok).toBe(true)

		const root = simpleGit(repo)
		const status = await root.status()
		expect(status.isClean()).toBe(true)
		const blob = await root.show(["main:b.txt"])
		expect(blob).toBe("new file\n")
		expect((await registry.get("changes"))?.status).toBe("merged")
	})

	test("merge reports conflicts, aborts cleanly, andks the workspace conflicted", async () => {
		const ws = await service.create({ name: "conflicter" })
		await fs.promises.writeFile(path.join(ws.path, "a.txt"), "workspace version\n")
		const wtGit = simpleGit(ws.path)
		await wtGit.add(".")
		await wtGit.commit("workspace change")

		// Diverge the base branch.
		const root = simpleGit(repo)
		await fs.promises.writeFile(path.join(repo, "a.txt"), "main version\n")
		await root.add(".")
		await root.commit("main change")

		const result = await service.merge({ name: "conflicter" })
		expect(result.ok).toBe(false)
		expect(result.conflicts).toContain("a.txt")

		const rootStatus = await root.status()
		expect(rootStatus.isClean()).toBe(true)
		expect((await root.show(["main:a.txt"])).trim()).toBe("main version")
		expect((await registry.get("conflicter"))?.status).toBe("conflicted")
	})

	test("merge refuses a busy workspace to avoid write conflicts", async () => {
		await service.create({ name: "busy-ws" })
		await service.claim("busy-ws", "some-agent")
		const result = await service.merge({ name: "busy-ws" })
		expect(result.ok).toBe(false)
		expect(result.reason).toContain("busy")
	})

	test("settled task claims permit merge while other owners remain protected", async () => {
		const settled = await service.create({ name: "settled-child" })
		const running = await service.create({ name: "running-child" })
		await service.claim(settled.name, "task:finished")
		await service.claim(running.name, "task:running")
		await fs.promises.writeFile(path.join(settled.path, "result.txt"), "verified result")
		await registry.releaseOwnedBy("task:finished")
		const merged = await service.merge({ name: settled.name })
		expect(merged.ok, merged.reason).toBe(true)
		expect(await fs.promises.readFile(path.join(repo, "result.txt"), "utf8")).toBe("verified result")
		const refused = await service.merge({ name: running.name })
		expect(refused.ok).toBe(false)
		expect(refused.reason).toContain("busy")
		expect((await registry.get(running.name))?.owner).toBe("task:running")
	})

	test("merge lets the occupying owner leave and continue", async () => {
		await service.create({ name: "self-busy" })
		await service.claim("self-busy", "task:task-1")
		const result = await service.merge({ name: "self-busy", allowOwner: "task-1" })
		expect(result.ok).toBe(true)
	})

	test("merge with no new commits is a no-op success", async () => {
		await service.create({ name: "empty" })
		const result = await service.merge({ name: "empty" })
		expect(result.ok).toBe(true)
		expect(result.mergedCommits).toBe("0")
	})

	test("publishes into a dirty main checkout without discarding unrelated edits", async () => {
		const ws = await service.create({ name: "dirty-main" })
		const root = simpleGit(repo)
		await fs.promises.writeFile(path.join(repo, "a.txt"), "user edit\n")
		await fs.promises.writeFile(path.join(repo, "notes.txt"), "untracked note\n")
		const before = await root.diff()
		await fs.promises.writeFile(path.join(ws.path, "b.txt"), "agent output\n")
		const result = await service.merge({ name: ws.name })
		expect(result.ok, result.reason).toBe(true)
		expect(await root.show(["main:b.txt"])).toBe("agent output\n")
		expect(await fs.promises.readFile(path.join(repo, "b.txt"), "utf8")).toBe("agent output\n")
		expect(await root.diff()).toBe(before)
		expect(await fs.promises.readFile(path.join(repo, "notes.txt"), "utf8")).toBe("untracked note\n")
		expect((await root.status()).not_added).toContain("notes.txt")
		expect((await registry.get(ws.name))?.status).toBe("merged")
		expect((await service.merge({ name: ws.name })).mergedCommits).toBe("0")
	})

	test("preserves staged and unstaged versions of an unrelated file", async () => {
		const ws = await service.create({ name: "staged-main" })
		const root = simpleGit(repo)
		await fs.promises.writeFile(path.join(repo, "a.txt"), "staged user edit\n")
		await root.add("a.txt")
		await fs.promises.writeFile(path.join(repo, "a.txt"), "additional unstaged edit\n")
		const staged = await root.diff(["--cached"])
		const unstaged = await root.diff()
		await fs.promises.writeFile(path.join(ws.path, "b.txt"), "agent output\n")
		const result = await service.merge({ name: ws.name })
		expect(result.ok, result.reason).toBe(true)
		expect(await root.diff(["--cached"])).toBe(staged)
		expect(await root.diff()).toBe(unstaged)
		expect(await root.show([":a.txt"])).toBe("staged user edit\n")
		expect(await root.show(["main:b.txt"])).toBe("agent output\n")
	})

	test("refuses overlapping local modifications without false success or source deletion", async () => {
		const ws = await service.create({ name: "overlap" })
		const root = simpleGit(repo)
		const head = (await root.revparse(["main"])).trim()
		await fs.promises.writeFile(path.join(repo, "a.txt"), "user working copy\n")
		await fs.promises.writeFile(path.join(ws.path, "a.txt"), "agent working copy\n")
		const result = await service.merge({ name: ws.name, removeAfter: true })
		expect(result.ok).toBe(false)
		expect(result.reason).toContain("could not be published")
		expect((await root.revparse(["main"])).trim()).toBe(head)
		expect(await fs.promises.readFile(path.join(repo, "a.txt"), "utf8")).toBe("user working copy\n")
		expect(await fs.promises.readFile(path.join(ws.path, "a.txt"), "utf8")).toBe("agent working copy\n")
		expect((await registry.get(ws.name))?.status).not.toBe("merged")
		expect((await root.status()).conflicted).toEqual([])
		expect(await root.raw(["stash", "list"])).toBe("")
	})

	test("refuses an untracked overwrite and succeeds after the obstruction is moved", async () => {
		const ws = await service.create({ name: "untracked-overlap" })
		const root = simpleGit(repo)
		const head = (await root.revparse(["main"])).trim()
		await fs.promises.writeFile(path.join(repo, "b.txt"), "user untracked\n")
		await fs.promises.writeFile(path.join(ws.path, "b.txt"), "agent tracked\n")
		expect((await service.merge({ name: ws.name })).ok).toBe(false)
		expect((await root.revparse(["main"])).trim()).toBe(head)
		expect(await fs.promises.readFile(path.join(repo, "b.txt"), "utf8")).toBe("user untracked\n")
		await fs.promises.rename(path.join(repo, "b.txt"), path.join(repo, "user-backup.txt"))
		const result = await service.merge({ name: ws.name })
		expect(result.ok, result.reason).toBe(true)
		expect(await root.show(["main:b.txt"])).toBe("agent tracked\n")
		expect(await fs.promises.readFile(path.join(repo, "user-backup.txt"), "utf8")).toBe("user untracked\n")
	})

	test("updates an un-checked-out target ref without changing the current branch", async () => {
		const ws = await service.create({ name: "other-branch" })
		const root = simpleGit(repo)
		await root.checkoutLocalBranch("scratch")
		const scratchHead = (await root.revparse(["HEAD"])).trim()
		await fs.promises.writeFile(path.join(repo, "a.txt"), "scratch edit\n")
		await fs.promises.writeFile(path.join(ws.path, "b.txt"), "agent output\n")
		const result = await service.merge({ name: ws.name })
		expect(result.ok, result.reason).toBe(true)
		expect((await root.raw(["symbolic-ref", "--short", "HEAD"])).trim()).toBe("scratch")
		expect((await root.revparse(["HEAD"])).trim()).toBe(scratchHead)
		expect(await root.show(["main:b.txt"])).toBe("agent output\n")
		expect(fs.existsSync(path.join(repo, "b.txt"))).toBe(false)
		expect(await fs.promises.readFile(path.join(repo, "a.txt"), "utf8")).toBe("scratch edit\n")
	})

	test("publishes to the real target checkout when it lives in another worktree", async () => {
		const ws = await service.create({ name: "target-worktree" })
		const root = simpleGit(repo)
		await root.checkoutLocalBranch("scratch")
		const target = path.join(repo, ".kilocode", "worktrees", "target with spaces")
		await root.raw(["worktree", "add", target, "main"])
		await fs.promises.writeFile(path.join(target, "a.txt"), "target user edit\n")
		await fs.promises.writeFile(path.join(ws.path, "b.txt"), "agent output\n")
		const result = await service.merge({ name: ws.name })
		expect(result.ok, result.reason).toBe(true)
		expect(await fs.promises.readFile(path.join(target, "b.txt"), "utf8")).toBe("agent output\n")
		expect(await fs.promises.readFile(path.join(target, "a.txt"), "utf8")).toBe("target user edit\n")
		expect(fs.existsSync(path.join(repo, "b.txt"))).toBe(false)
		expect((await simpleGit(target).revparse(["HEAD"])).trim()).toBe((await root.revparse(["main"])).trim())
	})

	test("invalid target references fail instead of reporting nothing to merge", async () => {
		const ws = await service.create({ name: "invalid-target" })
		await registry.register({ ...ws, baseBranch: "missing-branch" })
		await fs.promises.writeFile(path.join(ws.path, "b.txt"), "preserve me\n")
		const result = await service.merge({ name: ws.name, removeAfter: true })
		expect(result.ok).toBe(false)
		expect(fs.existsSync(ws.path)).toBe(true)
		expect((await registry.get(ws.name))?.status).not.toBe("merged")
	})

	test("path-filtered merge applies only selected files and keeps the rest in the workspace", async () => {
		const ws = await service.create({ name: "partial" })
		await fs.promises.mkdir(path.join(ws.path, "src"), { recursive: true })
		await fs.promises.writeFile(path.join(ws.path, "src", "keep.ts"), "keep\n")
		await fs.promises.writeFile(path.join(ws.path, "src", "skip.ts"), "skip\n")
		await fs.promises.writeFile(path.join(ws.path, "notes.txt"), "notes\n")
		const result = await service.merge({ name: ws.name, paths: ["src/keep.ts"] })
		expect(result.ok, result.reason).toBe(true)
		expect(result.mergedPaths).toEqual(["src/keep.ts"])
		expect(result.skippedPaths).toEqual(expect.arrayContaining(["src/skip.ts", "notes.txt"]))
		expect(await simpleGit(repo).show(["main:src/keep.ts"])).toBe("keep\n")
		expect(fs.existsSync(path.join(repo, "src", "skip.ts"))).toBe(false)
		expect(fs.existsSync(path.join(repo, "notes.txt"))).toBe(false)
		expect(await fs.promises.readFile(path.join(ws.path, "src", "skip.ts"), "utf8")).toBe("skip\n")
		expect((await registry.get(ws.name))?.status).toBe("available")
	})

	test("path-filtered merge refuses delete_after so remaining files are not lost", async () => {
		const ws = await service.create({ name: "keep-tree" })
		await fs.promises.writeFile(path.join(ws.path, "keep.txt"), "keep\n")
		await fs.promises.writeFile(path.join(ws.path, "other.txt"), "other\n")
		const result = await service.merge({ name: ws.name, paths: ["keep.txt"], removeAfter: true })
		expect(result.ok).toBe(false)
		expect(result.reason).toContain("Cannot delete")
		expect(fs.existsSync(ws.path)).toBe(true)
		expect(fs.existsSync(path.join(repo, "keep.txt"))).toBe(false)
	})

	test("empty paths array is refused instead of merging the whole workspace", async () => {
		const ws = await service.create({ name: "empty-paths" })
		await fs.promises.writeFile(path.join(ws.path, "all.txt"), "all\n")
		const result = await service.merge({ name: ws.name, paths: [] })
		expect(result.ok).toBe(false)
		expect(result.reason).toContain("empty")
		expect(fs.existsSync(path.join(repo, "all.txt"))).toBe(false)
	})

	test("undo restores the parent checkout after a full merge", async () => {
		const ws = await service.create({ name: "undo-full" })
		const root = simpleGit(repo)
		const before = (await root.revparse(["main"])).trim()
		await fs.promises.writeFile(path.join(ws.path, "agent.txt"), "from agent\n")
		const merged = await service.merge({ name: ws.name })
		expect(merged.ok, merged.reason).toBe(true)
		expect(await fs.promises.readFile(path.join(repo, "agent.txt"), "utf8")).toBe("from agent\n")
		expect((await registry.get(ws.name))?.lastMergeFromSha).toBe(before)
		expect((await registry.get(ws.name))?.lastMergeToSha).toBe((await root.revparse(["main"])).trim())

		const undone = await service.undoMerge(ws.name)
		expect(undone.ok, undone.reason).toBe(true)
		expect((await root.revparse(["main"])).trim()).toBe(before)
		expect(fs.existsSync(path.join(repo, "agent.txt"))).toBe(false)
		expect(await fs.promises.readFile(path.join(ws.path, "agent.txt"), "utf8")).toBe("from agent\n")
		expect((await registry.get(ws.name))?.status).toBe("available")
		expect((await registry.get(ws.name))?.lastMergeFromSha).toBeUndefined()
		expect((await registry.get(ws.name))?.lastMergeToSha).toBeUndefined()
	})

	test("undo restores only the selected-path merge and keeps unmerged workspace files", async () => {
		const ws = await service.create({ name: "undo-paths" })
		const root = simpleGit(repo)
		const before = (await root.revparse(["main"])).trim()
		await fs.promises.mkdir(path.join(ws.path, "src"), { recursive: true })
		await fs.promises.writeFile(path.join(ws.path, "src", "keep.ts"), "keep\n")
		await fs.promises.writeFile(path.join(ws.path, "src", "skip.ts"), "skip\n")
		const merged = await service.merge({ name: ws.name, paths: ["src/keep.ts"] })
		expect(merged.ok, merged.reason).toBe(true)
		expect(await fs.promises.readFile(path.join(repo, "src", "keep.ts"), "utf8")).toBe("keep\n")
		expect(fs.existsSync(path.join(repo, "src", "skip.ts"))).toBe(false)

		const undone = await service.undoMerge(ws.name)
		expect(undone.ok, undone.reason).toBe(true)
		expect((await root.revparse(["main"])).trim()).toBe(before)
		expect(fs.existsSync(path.join(repo, "src", "keep.ts"))).toBe(false)
		expect(await fs.promises.readFile(path.join(ws.path, "src", "keep.ts"), "utf8")).toBe("keep\n")
		expect(await fs.promises.readFile(path.join(ws.path, "src", "skip.ts"), "utf8")).toBe("skip\n")
	})

	test("undo refuses when the parent branch moved past the recorded merge", async () => {
		const ws = await service.create({ name: "undo-moved" })
		const root = simpleGit(repo)
		await fs.promises.writeFile(path.join(ws.path, "agent.txt"), "from agent\n")
		expect((await service.merge({ name: ws.name })).ok).toBe(true)
		await fs.promises.writeFile(path.join(repo, "later.txt"), "later parent commit\n")
		await root.add("later.txt")
		await root.commit("later parent work")

		const undone = await service.undoMerge(ws.name)
		expect(undone.ok).toBe(false)
		expect(undone.reason).toMatch(/moved past the recorded merge/)
		expect(fs.existsSync(path.join(repo, "agent.txt"))).toBe(true)
		expect(fs.existsSync(path.join(repo, "later.txt"))).toBe(true)
	})

	test("undo of a no-op merge succeeds without rewriting HEAD", async () => {
		const ws = await service.create({ name: "undo-noop" })
		const root = simpleGit(repo)
		const before = (await root.revparse(["main"])).trim()
		expect((await service.merge({ name: ws.name })).mergedCommits).toBe("0")
		const undone = await service.undoMerge(ws.name)
		expect(undone.ok, undone.reason).toBe(true)
		expect(undone.reason).toMatch(/no-op/)
		expect((await root.revparse(["main"])).trim()).toBe(before)
	})

	test("second undo after a successful undo has no recorded merge", async () => {
		const ws = await service.create({ name: "undo-twice" })
		await fs.promises.writeFile(path.join(ws.path, "agent.txt"), "from agent\n")
		expect((await service.merge({ name: ws.name })).ok).toBe(true)
		expect((await service.undoMerge(ws.name)).ok).toBe(true)
		const second = await service.undoMerge(ws.name)
		expect(second.ok).toBe(false)
		expect(second.reason).toMatch(/no recorded merge/)
	})

	test("undo keeps unrelated dirty parent files", async () => {
		const ws = await service.create({ name: "undo-dirty" })
		const root = simpleGit(repo)
		await fs.promises.writeFile(path.join(repo, "a.txt"), "user dirty\n")
		await fs.promises.writeFile(path.join(ws.path, "agent.txt"), "from agent\n")
		expect((await service.merge({ name: ws.name })).ok).toBe(true)
		expect(await fs.promises.readFile(path.join(repo, "a.txt"), "utf8")).toBe("user dirty\n")
		const undone = await service.undoMerge(ws.name)
		expect(undone.ok, undone.reason).toBe(true)
		expect(fs.existsSync(path.join(repo, "agent.txt"))).toBe(false)
		expect(await fs.promises.readFile(path.join(repo, "a.txt"), "utf8")).toBe("user dirty\n")
		expect(await root.raw(["stash", "list"])).toBe("")
	})

	test("undo still works after delete_after because the merge tombstone is kept", async () => {
		const ws = await service.create({ name: "undo-deleted" })
		const root = simpleGit(repo)
		const before = (await root.revparse(["main"])).trim()
		const wtPath = ws.path
		await fs.promises.writeFile(path.join(wtPath, "agent.txt"), "from agent\n")
		const merged = await service.merge({ name: ws.name, removeAfter: true })
		expect(merged.ok, merged.reason).toBe(true)
		expect(fs.existsSync(wtPath)).toBe(false)
		expect(await fs.promises.readFile(path.join(repo, "agent.txt"), "utf8")).toBe("from agent\n")
		expect((await registry.get(ws.name))?.lastMergeFromSha).toBe(before)
		expect((await registry.get(ws.name))?.lastMergeToSha).toBe((await root.revparse(["main"])).trim())

		await registry.prune()
		expect((await registry.get(ws.name))?.lastMergeToSha).toBeDefined()

		const undone = await service.undoMerge(ws.name)
		expect(undone.ok, undone.reason).toBe(true)
		expect((await root.revparse(["main"])).trim()).toBe(before)
		expect(fs.existsSync(path.join(repo, "agent.txt"))).toBe(false)
		expect(await registry.get(ws.name)).toBeUndefined()
	})

	test("delete_after still records a tombstone if prune races during worktree removal", async () => {
		const ws = await service.create({ name: "undo-race" })
		const root = simpleGit(repo)
		const before = (await root.revparse(["main"])).trim()
		const wtPath = ws.path
		await fs.promises.writeFile(path.join(wtPath, "agent.txt"), "from agent\n")
		const originalRemove = service.removeWorktree.bind(service)
		service.removeWorktree = async (worktreePath: string) => {
			await originalRemove(worktreePath)
			await registry.prune()
		}
		const merged = await service.merge({ name: ws.name, removeAfter: true })
		expect(merged.ok, merged.reason).toBe(true)
		expect(fs.existsSync(wtPath)).toBe(false)
		expect((await registry.get(ws.name))?.lastMergeFromSha).toBe(before)
		expect((await registry.get(ws.name))?.lastMergeToSha).toBe((await root.revparse(["main"])).trim())
		const undone = await service.undoMerge(ws.name)
		expect(undone.ok, undone.reason).toBe(true)
		expect((await root.revparse(["main"])).trim()).toBe(before)
		expect(fs.existsSync(path.join(repo, "agent.txt"))).toBe(false)
	})

	test("summaries include dirty file counts and busy state", async () => {
		await service.create({ name: "sum" })
		await service.claim("sum", "owner")
		await fs.promises.writeFile(path.join((await registry.get("sum"))!.path, "dirty.txt"), "x")
		const summaries = await service.summaries()
		const summary = summaries.find((s) => s.name === "sum")
		expect(summary?.status).toBe("busy")
		expect(summary?.owner).toBe("owner")
		expect(summary?.dirtyFiles).toBeGreaterThan(0)
	})
})
