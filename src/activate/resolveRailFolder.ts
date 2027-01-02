// kilocode_change - new file
import * as fs from "fs"
import * as path from "path"
import type { ParallelFolder } from "@roo-code/types"

function stripSlash(value: string): string {
	return value.replace(/[\\/]+$/, "")
}

function basename(value: string): string {
	const parts = stripSlash(value).split(/[\\/]/)
	return parts[parts.length - 1] ?? value
}

/**
 * Resolve the live left-rail folder that `parallel-rail-folder-name` would
 * click. Prefer an exact path, then a unique folder name / basename, then the
 * current conversation's folder or cwd. Archived folders are ignored.
 */
export function resolveRailFolderPath(
	folders: readonly ParallelFolder[],
	hint = "",
	fallback?: { folderPath?: string; cwd?: string },
): string | undefined {
	const live = folders.filter((folder) => !folder.archivedAt)
	const normalized = stripSlash(hint).trim()

	if (normalized) {
		const byPath = live.find((folder) => stripSlash(folder.path) === normalized)
		if (byPath) {
			return byPath.path
		}

		const byName = live.filter(
			(folder) => folder.name === normalized || folder.name.toLowerCase() === normalized.toLowerCase(),
		)
		if (byName.length === 1) {
			return byName[0]!.path
		}

		const byBase = live.filter((folder) => basename(folder.path) === normalized)
		if (byBase.length === 1) {
			return byBase[0]!.path
		}
	}

	if (fallback?.folderPath) {
		const match = live.find((folder) => stripSlash(folder.path) === stripSlash(fallback.folderPath!))
		if (match) {
			return match.path
		}
	}

	if (fallback?.cwd) {
		const cwd = stripSlash(fallback.cwd)
		const match = live.find((folder) => {
			const path = stripSlash(folder.path)
			return cwd === path || cwd.startsWith(`${path}/`) || cwd.startsWith(`${path}\\`)
		})
		if (match) {
			return match.path
		}
	}

	if (live.length === 1) {
		return live[0]!.path
	}

	return undefined
}

export function isExistingAbsoluteDir(value: string): boolean {
	const hint = value.trim()
	if (!path.isAbsolute(hint)) {
		return false
	}
	try {
		return fs.statSync(hint).isDirectory()
	} catch {
		return false
	}
}

/** Match a live left-rail folder, or register an existing absolute directory. */
export async function resolveOrRegisterRailFolderPath(
	folders: ParallelFolder[],
	folderHint: string | undefined,
	current: { folderPath?: string; cwd?: string } | undefined,
	registerMainFolder: (absPath: string) => Promise<unknown>,
): Promise<string | undefined> {
	const hint = typeof folderHint === "string" ? folderHint.trim() : ""
	if (isExistingAbsoluteDir(hint)) {
		const liveMatch = resolveRailFolderPath(folders, hint)
		if (liveMatch && stripSlash(liveMatch) === stripSlash(hint)) {
			return liveMatch
		}
		await registerMainFolder(hint)
		return hint
	}
	return resolveRailFolderPath(folders, folderHint, current)
}
