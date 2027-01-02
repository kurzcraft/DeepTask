import { describe, expect, it, vi } from "vitest"

import type { ParallelFolder } from "@roo-code/types"

import { mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"

import { resolveOrRegisterRailFolderPath, resolveRailFolderPath } from "../resolveRailFolder"

function folder(path: string, extra: Partial<ParallelFolder> = {}): ParallelFolder {
	const name = path.split("/").filter(Boolean).pop() ?? path
	return { name, path, kind: "main", createdAt: 1, ...extra }
}

describe("resolveRailFolderPath", () => {
	const folders = [folder("/media/kurz/aleber/vscode/deeptask"), folder("/media/kurz/aleber/vscode/Scientist")]

	it("matches an exact live folder path (parallel-rail-folder-name data-folder-path)", () => {
		expect(resolveRailFolderPath(folders, "/media/kurz/aleber/vscode/Scientist")).toBe(
			"/media/kurz/aleber/vscode/Scientist",
		)
	})

	it("matches a unique live folder name", () => {
		expect(resolveRailFolderPath(folders, "Scientist")).toBe("/media/kurz/aleber/vscode/Scientist")
	})

	it("ignores archived folders so a click cannot revive them", () => {
		const mixed = [...folders, folder("/tmp/old", { archivedAt: 9 })]
		expect(resolveRailFolderPath(mixed, "old")).toBeUndefined()
		expect(resolveRailFolderPath(mixed, "/tmp/old")).toBeUndefined()
	})

	it("falls back to the current conversation folder, then cwd", () => {
		expect(resolveRailFolderPath(folders, "", { folderPath: "/media/kurz/aleber/vscode/deeptask" })).toBe(
			"/media/kurz/aleber/vscode/deeptask",
		)
		expect(
			resolveRailFolderPath(folders, "", {
				cwd: "/media/kurz/aleber/vscode/Scientist/.kilocode/worktrees/ws",
			}),
		).toBe("/media/kurz/aleber/vscode/Scientist")
	})

	it("uses the only live folder when no hint is given", () => {
		expect(resolveRailFolderPath([folders[0]!], "")).toBe("/media/kurz/aleber/vscode/deeptask")
		expect(resolveRailFolderPath(folders, "")).toBeUndefined()
	})

	it("registers an unregistered existing absolute directory", async () => {
		const dir = mkdtempSync(join(tmpdir(), "deeptask-rail-"))
		try {
			const register = vi.fn().mockResolvedValue({ name: "tmp", path: dir, kind: "main", createdAt: 1 })
			await expect(resolveOrRegisterRailFolderPath([], dir, undefined, register)).resolves.toBe(dir)
			expect(register).toHaveBeenCalledWith(dir)
		} finally {
			rmSync(dir, { recursive: true, force: true })
		}
	})

	it("does not register a missing path or a live-rail name miss", async () => {
		const register = vi.fn()
		await expect(
			resolveOrRegisterRailFolderPath(folders, "/no/such/deeptask-folder", undefined, register),
		).resolves.toBeUndefined()
		await expect(
			resolveOrRegisterRailFolderPath(folders, "MissingName", undefined, register),
		).resolves.toBeUndefined()
		expect(register).not.toHaveBeenCalled()
	})

	it("does not re-register a folder already on the live rail", async () => {
		const register = vi.fn()
		await expect(
			resolveOrRegisterRailFolderPath(folders, "/media/kurz/aleber/vscode/Scientist", undefined, register),
		).resolves.toBe("/media/kurz/aleber/vscode/Scientist")
		expect(register).not.toHaveBeenCalled()
	})

	it("registers an existing absolute dir instead of falling back to the current folder", async () => {
		const dir = mkdtempSync(join(tmpdir(), "deeptask-rail-abs-"))
		try {
			const register = vi.fn().mockResolvedValue({ name: "tmp", path: dir, kind: "main", createdAt: 1 })
			await expect(
				resolveOrRegisterRailFolderPath(
					folders,
					dir,
					{ folderPath: "/media/kurz/aleber/vscode/deeptask" },
					register,
				),
			).resolves.toBe(dir)
			expect(register).toHaveBeenCalledWith(dir)
		} finally {
			rmSync(dir, { recursive: true, force: true })
		}
	})
})
