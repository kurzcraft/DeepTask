// kilocode_change - new file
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
