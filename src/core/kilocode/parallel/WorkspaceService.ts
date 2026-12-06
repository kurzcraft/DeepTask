/**
 * WorkspaceService - git worktree workspace operations for parallel agents (kilocode_change - new file)
 *
 * Conflict-safety rules:
 * - a workspace must be claimed (busy) before any agent writes to it
 * - prepare merges in an isolated temporary tree, then fast-forward the actual
 *   target checkout without stashing or discarding unrelated local changes;
 *   overlapping changes block publication and retain the source workspace
 * - conflicts abort cleanly and are reported back to the model with the
 *   conflicted file list so it can resolve them in the workspace worktree
 */

import * as fs from "fs"
import * as path from "path"
import simpleGit, { type SimpleGit } from "simple-git"
import type { ParallelWorkspace } from "@roo-code/types"

import { fileMatchesMergePaths, normalizeMergePathSpecs } from "./mergePaths"
import { WorkspaceRegistry } from "./WorkspaceRegistry"

export interface WorkspaceSummary {
	name: string
	path: string
	branch: string
	baseBranch: string
	status: ParallelWorkspace["status"]
	owner?: string
	createdAt: number
	dirtyFiles: number
	aheadOfBase: number
}

export interface MergeResult {
	ok: boolean
	mergedCommits?: string
	conflicts?: string[]
	reason?: string
	fromSha?: string
	toSha?: string
	mergedPaths?: string[]
	skippedPaths?: string[]
}

const WORKTREES_DIR = [".kilocode", "worktrees"]

export class WorkspaceService {
	constructor(
		private readonly projectRoot: string,
		private readonly registry: WorkspaceRegistry,
	) {}

	private git(dir: string = this.projectRoot): SimpleGit {
		return simpleGit(dir)
	}

	/** Resolves the main working tree so creating from a worktree still lands under the repo root. */
	private async gitRoot(): Promise<string> {
		try {
			const common = (await this.git().raw(["rev-parse", "--git-common-dir"])).trim().replace(/[\\/]+$/, "")
			if (common) {
				const gitDir = path.resolve(this.projectRoot, common)
				const marker = `${path.sep}.git`
				const idx = gitDir.lastIndexOf(marker)
				if (idx >= 0) {
					return gitDir.slice(0, idx)
				}
			}
		} catch {
			// fall through to show-toplevel
		}
		try {
			const root = (await this.git().raw(["rev-parse", "--show-toplevel"])).trim()
			return root || this.projectRoot
		} catch {
			return this.projectRoot
		}
	}

	private worktreePath(name: string): string {
		return path.join(this.projectRoot, ...WORKTREES_DIR, name)
	}

	static sanitizeName(input: string): string {
		const sanitized = input
			.trim()
			.toLowerCase()
			.replace(/[^a-z0-9-]+/g, "-")
			.replace(/^-+|-+$/g, "")
			.replace(/-+/g, "-")
			.slice(0, 40)
		return sanitized || `workspace-${Date.now()}`
	}

	async detectDefaultBranch(): Promise<string> {
		const git = this.git()
		try {
			const current = (await git.raw(["rev-parse", "--abbrev-ref", "HEAD"])).trim()
			if (current && current !== "HEAD") {
				return current
			}
		} catch {
			// detached HEAD or not a repo
		}
		try {
			const remoteHead = await git.raw(["symbolic-ref", "--short", "refs/remotes/origin/HEAD"])
			const match = remoteHead.trim().match(/^origin\/(.+)$/)
			if (match) {
				return match[1]
			}
		} catch {
			// no remote HEAD configured
		}
		try {
			const branches = await git.branch()
			if (branches.all.includes("main")) return "main"
			if (branches.all.includes("master")) return "master"
		} catch {
			// ignore
		}
		return "HEAD"
	}

	private async isGitRepository(gitAtRoot: SimpleGit): Promise<boolean> {
		try {
			const inside = (await gitAtRoot.raw(["rev-parse", "--is-inside-work-tree"])).trim()
			return inside === "true"
		} catch {
			return false
		}
	}

	private async ensureGitRepository(repoRoot: string): Promise<SimpleGit> {
		const gitAtRoot = this.git(repoRoot)
		if (await this.isGitRepository(gitAtRoot)) {
			return gitAtRoot
		}
		await gitAtRoot.init()
		const userName = (await gitAtRoot.getConfig("user.name")).value
		const userEmail = (await gitAtRoot.getConfig("user.email")).value
		if (!userName) {
			await gitAtRoot.addConfig("user.name", "Deeptask")
		}
		if (!userEmail) {
			await gitAtRoot.addConfig("user.email", "deeptask@local")
		}
		const status = await gitAtRoot.status()
		const hasHead = Boolean(await gitAtRoot.raw(["rev-parse", "--verify", "HEAD"]).catch(() => ""))
		if (status.files.length > 0 || !hasHead) {
			try {
				await gitAtRoot.raw(["add", "-A"])
				await gitAtRoot.commit("chore: initialize repository for Deeptask workspaces")
			} catch (error) {
				const detail = error instanceof Error ? error.message : String(error)
				throw new Error(`Failed to initialize git in "${repoRoot}": ${detail}`)
			}
		}
		return gitAtRoot
	}

	private async uniqueWorkspaceName(repoRoot: string, baseName: string): Promise<{ name: string; path: string }> {
		let name = baseName
		let suffix = 2
		while (true) {
			const wtPath = path.join(repoRoot, ...WORKTREES_DIR, name)
			if (!(await this.registry.get(name)) && !fs.existsSync(wtPath)) {
				return { name, path: wtPath }
			}
			name = `${baseName}-${suffix}`
			suffix += 1
		}
	}

	async create(params: { name?: string; description?: string; folderPath?: string }): Promise<ParallelWorkspace> {
		const repoRoot = params.folderPath ?? (await this.gitRoot())
		const gitAtRoot = await this.ensureGitRepository(repoRoot)

		const currentBranch = (await gitAtRoot.raw(["rev-parse", "--abbrev-ref", "HEAD"]).catch(() => "HEAD")).trim()
		const startPoint = currentBranch && currentBranch !== "HEAD" ? currentBranch : "HEAD"
		const baseBranch = startPoint === "HEAD" ? await this.detectDefaultBranch() : startPoint
		const baseName = WorkspaceService.sanitizeName(params.name || params.description || "workspace")
		const unique = await this.uniqueWorkspaceName(repoRoot, baseName)
		const name = unique.name
		const wtPath = unique.path

		const worktreesDir = path.join(repoRoot, ...WORKTREES_DIR)
		await fs.promises.mkdir(worktreesDir, { recursive: true })
		await this.ensureGitExclude(repoRoot)

		let branch = `deeptask/${name}`
		// kilocode_change start: DEFECT V2 — an interrupted/cancelled write
		// subagent's cleanup can remove the worktree directory while leaving
		// the branch behind, and git's LOCALIZED error text (e.g. Chinese
		// "一个分支名 ... 已经存在") evades the English leftover regex below,
		// so the next same-name create fails permanently (the dispatch failed
		// with "writer-worktree" until the branch was deleted by hand). Probe
		// the branch explicitly (locale-independent) and delete true leftovers
		// — branches no worktree has checked out and no registry entry owns.
		const branchSha = await gitAtRoot
			.raw(["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`])
			.catch(() => "")
		if (branchSha && branchSha.trim().length > 0) {
			const porcelain = await gitAtRoot.raw(["worktree", "list", "--porcelain"]).catch(() => "")
			const checkedOut = porcelain.split("\n").some((line) => line.trim() === `branch ${branch}`)
			const registered = await this.registry.get(name)
			if (!checkedOut && !registered) {
				await gitAtRoot.raw(["branch", "-D", branch]).catch(() => undefined)
			}
		}
		// kilocode_change end
		try {
			await gitAtRoot.raw(["worktree", "add", "-b", branch, wtPath, startPoint])
		} catch (error) {
			const detail = error instanceof Error ? error.message : String(error)
			const leftover = /already exists|already used|is already checked out|not a valid path/i.test(detail)
			if (!leftover) {
				throw new Error(
					`Failed to add git worktree "${name}" (branch ${branch} from ${startPoint}) at ${wtPath}: ${detail}`,
				)
			}
			if (fs.existsSync(wtPath)) {
				await fs.promises.rm(wtPath, { recursive: true, force: true }).catch(() => undefined)
			}
			const retryName = `${name}-${Date.now().toString(36)}`
			const retryPath = path.join(repoRoot, ...WORKTREES_DIR, retryName)
			branch = `deeptask/${retryName}`
			try {
				await gitAtRoot.raw(["worktree", "add", "-b", branch, retryPath, startPoint])
				return await this.registerCreatedWorkspace({
					name: retryName,
					path: retryPath,
					branch,
					baseBranch: baseBranch === "HEAD" ? startPoint : baseBranch,
					folderPath: params.folderPath ?? repoRoot,
				})
			} catch (retryError) {
				const retryDetail = retryError instanceof Error ? retryError.message : String(retryError)
				throw new Error(
					`Failed to add git worktree "${name}" (branch ${branch} from ${startPoint}) at ${retryPath}: ${retryDetail}`,
				)
			}
		}

		const entry: ParallelWorkspace = {
			name,
			path: wtPath,
			branch,
			baseBranch: baseBranch === "HEAD" ? startPoint : baseBranch,
			status: "available",
			folderPath: params.folderPath ?? repoRoot,
			createdAt: Date.now(),
			updatedAt: Date.now(),
		}
		await this.registry.register(entry)
		return entry
	}

	private async registerCreatedWorkspace(params: {
		name: string
		path: string
		branch: string
		baseBranch: string
		folderPath: string
	}): Promise<ParallelWorkspace> {
		const entry: ParallelWorkspace = {
			name: params.name,
			path: params.path,
			branch: params.branch,
			baseBranch: params.baseBranch,
			status: "available",
			folderPath: params.folderPath,
			createdAt: Date.now(),
			updatedAt: Date.now(),
		}
		await this.registry.register(entry)
		return entry
	}

	async claim(name: string, owner: string): Promise<ParallelWorkspace | undefined> {
		return this.registry.claim(name, owner)
	}

	async release(name: string, status: ParallelWorkspace["status"] = "available"): Promise<void> {
		await this.registry.release(name, status)
	}

	/**
	 * Register Deeptask worktrees that already exist on disk but are missing
	 * from the in-memory registry (e.g. after a window reload before create).
	 */
	async hydrateFromDisk(): Promise<ParallelWorkspace[]> {
		await this.registry.prune()
		const worktreesDir = path.join(this.projectRoot, ...WORKTREES_DIR)
		const added: ParallelWorkspace[] = []
		let dirents: fs.Dirent[]
		try {
			dirents = await fs.promises.readdir(worktreesDir, { withFileTypes: true })
		} catch (error) {
			const code = (error as NodeJS.ErrnoException).code
			if (code === "ENOENT") {
				return added
			}
			console.error("[WorkspaceService] failed to read worktrees directory:", error)
			return added
		}

		const existingPaths = new Set(this.registry.list().map((workspace) => path.resolve(workspace.path)))
		const baseBranch = await this.detectDefaultBranch()

		for (const dirent of dirents) {
			if (!dirent.isDirectory() || dirent.name.startsWith(".")) {
				continue
			}
			const wtPath = path.resolve(worktreesDir, dirent.name)
			if ((await this.registry.get(dirent.name)) || existingPaths.has(wtPath)) {
				continue
			}
			if (!fs.existsSync(path.join(wtPath, ".git"))) {
				continue
			}

			let branch = `deeptask/${dirent.name}`
			try {
				const current = (await this.git(wtPath).raw(["rev-parse", "--abbrev-ref", "HEAD"])).trim()
				if (current && current !== "HEAD") {
					branch = current
				}
			} catch (error) {
				console.warn("[WorkspaceService] failed to read worktree branch:", error)
			}

			let createdAt = Date.now()
			try {
				createdAt = Math.floor((await fs.promises.stat(wtPath)).mtimeMs)
			} catch (error) {
				console.warn("[WorkspaceService] failed to stat worktree directory:", error)
			}

			const entry: ParallelWorkspace = {
				name: dirent.name,
				path: wtPath,
				branch,
				baseBranch,
				status: "available",
				folderPath: this.projectRoot,
				createdAt,
				updatedAt: Date.now(),
			}
			await this.registry.register(entry)
			existingPaths.add(wtPath)
			added.push(entry)
		}

		return added
	}

	async summaries(): Promise<WorkspaceSummary[]> {
		await this.registry.prune()
		const result: WorkspaceSummary[] = []
		for (const ws of this.registry.list()) {
			let dirtyFiles = 0
			let aheadOfBase = 0
			try {
				const wt = this.git(ws.path)
				const status = await wt.status()
				dirtyFiles = status.files.length
				const ahead = await wt.raw(["rev-list", "--count", `${ws.baseBranch}..HEAD`]).catch(() => "0")
				aheadOfBase = parseInt(ahead.trim(), 10) || 0
			} catch {
				// workspace dir missing or git failure; keep zeroed counters
			}
			result.push({
				name: ws.name,
				path: ws.path,
				branch: ws.branch,
				baseBranch: ws.baseBranch,
				status: ws.status,
				owner: ws.owner,
				createdAt: ws.createdAt,
				dirtyFiles,
				aheadOfBase,
			})
		}
		return result
	}

	async findByNameOrPath(nameOrPath: string): Promise<ParallelWorkspace | undefined> {
		const byName = await this.registry.get(nameOrPath)
		if (byName) {
			return byName
		}
		await this.registry.load()
		const resolved = path.resolve(nameOrPath)
		return this.registry.list().find((workspace) => path.resolve(workspace.path) === resolved)
	}

	async merge(params: {
		name: string
		removeAfter?: boolean
		allowOwner?: string
		paths?: string[] | null
	}): Promise<MergeResult> {
		await this.registry.load(true)
		const entry = await this.registry.get(params.name)
		if (!entry) {
			return { ok: false, reason: `Unknown workspace "${params.name}".` }
		}
		const normalizedPaths = normalizeMergePathSpecs(params.paths)
		if (!normalizedPaths.ok) {
			return { ok: false, reason: normalizedPaths.reason }
		}
		const selectedPaths = normalizedPaths.paths
		if (selectedPaths.length > 0 && params.removeAfter) {
			return {
				ok: false,
				reason: "Cannot delete the workspace after a path-filtered merge; remaining files would be lost. Merge remaining paths first or omit delete_after.",
			}
		}
		if (entry.status === "busy") {
			const owner = entry.owner ?? ""
			const canLeave =
				!!params.allowOwner && (owner === params.allowOwner || owner.endsWith(`:${params.allowOwner}`))
			if (canLeave) {
				await this.registry.release(params.name, "available", owner)
				await this.registry.load(true)
				if ((await this.registry.get(params.name))?.status === "busy") {
					return { ok: false, reason: "Workspace ownership changed; refusing to merge a busy tree." }
				}
			} else {
				return {
					ok: false,
					reason: `Workspace "${params.name}" is busy (owner: ${entry.owner ?? "unknown"}). Wait for it to finish before merging.`,
				}
			}
		}
		if (!fs.existsSync(entry.path)) {
			if (entry.lastMergeFromSha && entry.lastMergeToSha) {
				return {
					ok: false,
					reason: `Workspace directory no longer exists: ${entry.path}. Undo the last merge with workspace_merge undo:true name:"${entry.name}", or recreate the worktree before merging again.`,
				}
			}
			await this.registry.remove(entry.name)
			return { ok: false, reason: `Workspace directory no longer exists: ${entry.path}` }
		}

		const rootGit = this.git()
		const wtGit = this.git(entry.path)

		// Commit any pending work in the agent workspace so nothing is lost.
		try {
			const status = await wtGit.status()
			if (status.files.length > 0) {
				await wtGit.add("-A")
				await wtGit.commit(`chore: auto-commit parallel workspace ${entry.name} before merge`)
			}
		} catch (error) {
			return { ok: false, reason: `Failed to commit pending changes: ${String(error)}` }
		}

		// Prepare in isolation; publishing to the real target is a separate step.
		// A detached merge commit alone must NEVER be reported as a successful merge.
		const targetRef = `refs/heads/${entry.baseBranch}`
		let tmpMergeDir: string | undefined
		let published = false
		try {
			const baseHead = (await rootGit.revparse(["--verify", targetRef])).trim()
			const sourceHead = (await wtGit.revparse(["--verify", "HEAD"])).trim()
			const ahead = Number((await rootGit.raw(["rev-list", "--count", `${baseHead}..${sourceHead}`])).trim())
			if (!Number.isSafeInteger(ahead) || ahead < 0) {
				throw new Error("Cannot determine workspace commits; refusing to claim merge success.")
			}
			if (ahead === 0) {
				await this.registry.mark(entry.name, "merged", {
					path: entry.path,
					branch: entry.branch,
					baseBranch: entry.baseBranch,
					folderPath: entry.folderPath,
					createdAt: entry.createdAt,
					lastMergeFromSha: baseHead,
					lastMergeToSha: baseHead,
					lastMergeTargetRef: targetRef,
				})
				return {
					ok: true,
					mergedCommits: "0",
					fromSha: baseHead,
					toSha: baseHead,
					reason: "Nothing to merge (source already contained in target).",
				}
			}

			const worktreesDir = path.join(this.projectRoot, ...WORKTREES_DIR)
			await fs.promises.mkdir(worktreesDir, { recursive: true })
			tmpMergeDir = await fs.promises.mkdtemp(path.join(worktreesDir, ".tmp-merge-"))
			await rootGit.raw(["worktree", "add", "--detach", tmpMergeDir, baseHead])
			const mergeGit = this.git(tmpMergeDir)
			let mergedPaths: string[] | undefined
			let skippedPaths: string[] | undefined
			if (selectedPaths.length > 0) {
				const changedFiles = await this.listChangedFiles(mergeGit, baseHead, sourceHead)
				const selectedFiles = changedFiles.filter((file) => fileMatchesMergePaths(file, selectedPaths))
				skippedPaths = changedFiles.filter((file) => !fileMatchesMergePaths(file, selectedPaths))
				if (selectedFiles.length === 0) {
					return {
						ok: true,
						mergedCommits: "0",
						fromSha: baseHead,
						toSha: baseHead,
						mergedPaths: [],
						skippedPaths,
						reason: `Nothing to merge for paths ${selectedPaths.join(", ")} (those paths already match the target). Remaining workspace files were not merged.`,
					}
				}
				await this.checkoutSourceFiles(mergeGit, sourceHead, selectedFiles)
				await mergeGit.commit(
					`chore: merge selected paths from parallel workspace ${entry.name}`,
				)
				mergedPaths = selectedFiles
			} else {
				await mergeGit.merge(["--no-ff", "--no-edit", "--no-autostash", sourceHead])
				// Some Git wrappers parse only English conflict output. Verify repository
				// state independently, including locales where merge() does not reject.
				const unresolved = await mergeGit.raw(["diff", "--name-only", "--diff-filter=U", "-z"])
				if (unresolved.length > 0) {
					throw new Error("Merge has unresolved index conflicts; target branch was not updated.")
				}
				const preparedHead = (await mergeGit.revparse(["HEAD"])).trim()
				const missingCommits = (
					await mergeGit.raw(["rev-list", "--count", `${preparedHead}..${sourceHead}`])
				).trim()
				if (missingCommits !== "0") {
					throw new Error("Prepared merge does not contain the source commits; refusing publication.")
				}
			}
			const mergedHead = (await mergeGit.revparse(["HEAD"])).trim()

			// Locate the target's actual checkout, not the UI's current project root.
			// NUL porcelain preserves paths containing spaces, quotes and newlines.
			let fields: string[]
			let quotedPaths = false
			try {
				fields = (await rootGit.raw(["worktree", "list", "--porcelain", "-z"])).split("\0")
			} catch (nulListError) {
				// Older supported Git versions lack worktree list -z. Do not parse
				// localized error strings; a failed fallback still fails the merge.
				console.debug("[WorkspaceService] retrying legacy worktree porcelain:", nulListError)
				fields = (await rootGit.raw(["-c", "core.quotePath=false", "worktree", "list", "--porcelain"])).split(
					"\n",
				)
				quotedPaths = true
			}
			let currentPath: string | undefined
			let targetPath: string | undefined
			for (const field of fields) {
				if (field.startsWith("worktree ")) {
					const value = field.slice(9)
					// With quotePath=false, common escaped paths use JSON-compatible
					// quoting. Unsupported encodings fail closed, never update the wrong tree.
					currentPath = quotedPaths && value.startsWith('"') ? JSON.parse(value) : value
				}
				if (field === `branch ${targetRef}`) targetPath = currentPath
			}
			if ((await rootGit.revparse([targetRef])).trim() !== baseHead) {
				throw new Error("Target branch changed during merge preparation; retry against its latest state.")
			}
			if (targetPath) {
				const targetGit = this.git(targetPath)
				if ((await targetGit.raw(["symbolic-ref", "HEAD"])).trim() !== targetRef) {
					throw new Error("Target checkout switched branches; retry without moving the user's checkout.")
				}
				// Native Git preserves unrelated local changes and refuses overwrites.
				// No stash/reset/force: staged state and untracked files remain user-owned.
				await targetGit.merge(["--ff-only", "--no-autostash", mergedHead])
			} else {
				// No checkout to update: CAS prevents clobbering another publisher.
				await rootGit.raw(["update-ref", "-m", `Deeptask merge ${entry.name}`, targetRef, mergedHead, baseHead])
			}
			if ((await rootGit.revparse([targetRef])).trim() !== mergedHead) {
				throw new Error("Target branch verification failed; source workspace retained for inspection.")
			}
			published = true
			const mergeRecord = {
				path: entry.path,
				branch: entry.branch,
				baseBranch: entry.baseBranch,
				folderPath: entry.folderPath,
				createdAt: entry.createdAt,
				lastMergeFromSha: baseHead,
				lastMergeToSha: mergedHead,
				lastMergeTargetRef: targetRef,
			}
			// Record lastMerge* before deleting the worktree. The folder watcher
			// calls hydrateFromDisk → prune within 50ms of onDidDelete; if prune
			// runs after removeWorktree but before mark, the entry has no SHA yet
			// and is dropped, so undo reports Unknown workspace.
			await this.registry.mark(entry.name, selectedPaths.length > 0 ? "available" : "merged", mergeRecord)
			if (params.removeAfter) {
				await this.removeWorktree(entry.path)
			}
			const pathNote =
				mergedPaths && mergedPaths.length > 0
					? ` Selected paths: ${mergedPaths.slice(0, 20).join(", ")}${mergedPaths.length > 20 ? ", …" : ""}. Remaining workspace files were not merged.`
					: ""
			return {
				ok: true,
				mergedCommits: selectedPaths.length > 0 ? "1" : String(ahead),
				fromSha: baseHead,
				toSha: mergedHead,
				mergedPaths,
				skippedPaths,
				reason: `Merged ${entry.branch} into ${entry.baseBranch} (${mergedHead.slice(0, 12)}); ${targetPath ? `checkout updated at ${targetPath}` : "target branch reference updated"}.${pathNote} Undo with workspace_merge undo:true name:"${entry.name}".`,
			}
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error)
			let conflicts: string[] = []
			if (tmpMergeDir) {
				try {
					const unmerged = await this.git(tmpMergeDir).raw(["diff", "--name-only", "--diff-filter=U", "-z"])
					conflicts = unmerged.split("\0").filter(Boolean)
				} catch (inspectionError) {
					console.warn("[WorkspaceService] cannot inspect temporary merge:", inspectionError)
				}
			}
			if (conflicts.length > 0) await this.registry.mark(entry.name, "conflicted")
			return {
				ok: false,
				conflicts: conflicts.length > 0 ? conflicts : undefined,
				reason: `${published ? "Target updated but workspace bookkeeping failed" : "Merge could not be published to the target branch"}. No user changes were stashed or discarded; inspect the target and source workspace (${entry.path}) before retrying. ${message}`,
			}
		} finally {
			if (tmpMergeDir) {
				try {
					await rootGit.raw(["worktree", "remove", "--force", tmpMergeDir])
				} catch (cleanupError) {
					console.warn(`[WorkspaceService] temporary merge retained at ${tmpMergeDir}:`, cleanupError)
				}
			}
		}
	}

	/**
	 * Reverse the last successful merge of this workspace into its base branch.
	 * Only undoes when HEAD is still the recorded merge SHA (no later commits).
	 */
	async undoMerge(name: string): Promise<MergeResult> {
		await this.registry.load(true)
		const entry = await this.registry.get(name)
		if (!entry) {
			return { ok: false, reason: `Unknown workspace "${name}".` }
		}
		const fromSha = entry.lastMergeFromSha
		const toSha = entry.lastMergeToSha
		const targetRef = entry.lastMergeTargetRef ?? `refs/heads/${entry.baseBranch}`
		if (!fromSha || !toSha) {
			return { ok: false, reason: `Workspace "${name}" has no recorded merge to undo.` }
		}
		if (fromSha === toSha) {
			await this.registry.mark(entry.name, "available", {
				lastMergeFromSha: undefined,
				lastMergeToSha: undefined,
				lastMergeTargetRef: undefined,
			})
			return { ok: true, reason: `Nothing to undo for "${name}" (merge was a no-op).` }
		}
		const rootGit = this.git()
		try {
			const current = (await rootGit.revparse(["--verify", targetRef])).trim()
			if (current !== toSha) {
				return {
					ok: false,
					reason: `Cannot undo "${name}": ${targetRef} moved past the recorded merge (${toSha.slice(0, 12)} → ${current.slice(0, 12)}).`,
				}
			}
			const fields = (await rootGit.raw(["worktree", "list", "--porcelain", "-z"]).catch(async () =>
				rootGit.raw(["-c", "core.quotePath=false", "worktree", "list", "--porcelain"]),
			)).split(/\0|\n/)
			let currentPath: string | undefined
			let targetPath: string | undefined
			for (const field of fields) {
				if (field.startsWith("worktree ")) {
					currentPath = field.slice(9)
				}
				if (field === `branch ${targetRef}`) {
					targetPath = currentPath
				}
			}
			if (targetPath) {
				const targetGit = this.git(targetPath)
				if ((await targetGit.raw(["symbolic-ref", "HEAD"])).trim() !== targetRef) {
					return { ok: false, reason: `Cannot undo "${name}": target checkout is not on ${targetRef}.` }
				}
				await targetGit.reset(["--keep", fromSha])
			} else {
				await rootGit.raw(["update-ref", "-m", `Deeptask undo merge ${entry.name}`, targetRef, fromSha, toSha])
			}
			if ((await rootGit.revparse([targetRef])).trim() !== fromSha) {
				return { ok: false, reason: `Undo of "${name}" failed verification; ${targetRef} was not restored.` }
			}
			if (fs.existsSync(entry.path)) {
				await this.registry.mark(entry.name, "available", {
					lastMergeFromSha: undefined,
					lastMergeToSha: undefined,
					lastMergeTargetRef: undefined,
				})
			} else {
				await this.registry.remove(entry.name)
			}
			return {
				ok: true,
				fromSha: toSha,
				toSha: fromSha,
				reason: `Undid merge of "${name}" on ${targetRef} (${toSha.slice(0, 12)} → ${fromSha.slice(0, 12)}).`,
			}
		} catch (error) {
			return {
				ok: false,
				reason: `Undo of "${name}" failed: ${error instanceof Error ? error.message : String(error)}`,
			}
		}
	}

	private async listChangedFiles(git: SimpleGit, from: string, to: string): Promise<string[]> {
		const raw = await git.raw(["diff", "--name-only", "-z", from, to])
		return raw.split("\0").filter(Boolean)
	}

	private async checkoutSourceFiles(git: SimpleGit, sourceHead: string, files: string[]): Promise<void> {
		const present: string[] = []
		const deleted: string[] = []
		for (const file of files) {
			try {
				await git.raw(["cat-file", "-e", `${sourceHead}:${file}`])
				present.push(file)
			} catch {
				deleted.push(file)
			}
		}
		const chunkSize = 64
		for (let i = 0; i < present.length; i += chunkSize) {
			await git.checkout([sourceHead, "--", ...present.slice(i, i + chunkSize)])
		}
		for (let i = 0; i < deleted.length; i += chunkSize) {
			await git.raw(["rm", "-f", "--ignore-unmatch", "--", ...deleted.slice(i, i + chunkSize)])
		}
	}

	async fork(sourceName: string): Promise<ParallelWorkspace> {
		const source = await this.registry.get(sourceName)
		if (!source) {
			throw new Error(`Unknown workspace "${sourceName}".`)
		}
		return this.create({
			name: `${source.name}-fork`,
			folderPath: source.folderPath ?? (await this.gitRoot()),
		})
	}

	async deleteWorkspace(name: string): Promise<void> {
		const entry = await this.registry.get(name)
		if (!entry) {
			throw new Error(`Unknown workspace "${name}".`)
		}
		if (entry.status === "busy") {
			await this.registry.release(name, "available")
		}
		await this.removeWorktree(entry.path)
		await this.registry.remove(name)
	}

	async removeWorktree(worktreePath: string): Promise<void> {
		const repoRoot = await this.gitRoot()
		await this.git(repoRoot)
			.raw(["worktree", "remove", "--force", worktreePath])
			.catch(() => undefined)
		try {
			await fs.promises.rm(worktreePath, { recursive: true, force: true })
		} catch (error) {
			console.warn("[WorkspaceService] failed to remove leftover worktree directory:", error)
		}
	}

	private async ensureGitExclude(repoRoot: string = this.projectRoot): Promise<void> {
		const entry = ".kilocode/worktrees/"
		try {
			const gitDir = path.join(repoRoot, ".git")
			const stat = await fs.promises.stat(gitDir)
			const resolved = stat.isDirectory()
				? gitDir
				: path.resolve(
						path.dirname(gitDir),
						fs
							.readFileSync(gitDir, "utf-8")
							.match(/^gitdir:\s*(.+)$/m)?.[1]
							?.trim() ?? "",
						"..",
						"..",
					)
			const excludePath = path.join(resolved, "info", "exclude")
			await fs.promises.mkdir(path.dirname(excludePath), { recursive: true })
			const content = fs.existsSync(excludePath) ? await fs.promises.readFile(excludePath, "utf-8") : ""
			if (!content.includes(entry)) {
				await fs.promises.appendFile(
					excludePath,
					`${content.endsWith("\n") || content === "" ? "" : "\n"}\n# Deeptask parallel agent worktrees\n${entry}\n`,
				)
			}
		} catch (error) {
			console.warn("[WorkspaceService] failed to update git exclude:", error)
		}
	}
}
