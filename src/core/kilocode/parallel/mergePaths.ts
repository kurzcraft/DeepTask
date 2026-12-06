/**
 * Path filters for workspace_merge. Omitted/null means "merge the whole
 * workspace". A provided list keeps unlisted files in the worktree.
 * An empty list is refused so it cannot silently become a full merge.
 */

export function normalizeMergePathSpecs(
	raw: string[] | undefined | null,
): { ok: true; paths: string[] } | { ok: false; reason: string } {
	if (raw == null) {
		return { ok: true, paths: [] }
	}
	if (!Array.isArray(raw)) {
		return { ok: false, reason: "paths must be an array of repo-relative file or directory paths." }
	}
	const paths: string[] = []
	const seen = new Set<string>()
	for (const item of raw) {
		if (typeof item !== "string") {
			return { ok: false, reason: "Every merge path must be a string." }
		}
		const trimmed = item.trim()
		if (!trimmed) {
			continue
		}
		if (trimmed.split(/[\\/]/).includes("..")) {
			return { ok: false, reason: `Refusing path traversal in merge path "${item}".` }
		}
		const posix = trimmed.replace(/\\/g, "/")
		if (posix.startsWith("/") || /^[A-Za-z]:/.test(posix)) {
			return { ok: false, reason: `Refusing absolute merge path "${item}". Use repo-relative paths.` }
		}
		const normalized = posix.replace(/\/+/g, "/").replace(/\/+$/, "")
		if (!normalized || normalized === ".") {
			continue
		}
		if (normalized === ".git" || normalized.startsWith(".git/")) {
			return { ok: false, reason: `Refusing to merge git internals "${item}".` }
		}
		if (!seen.has(normalized)) {
			seen.add(normalized)
			paths.push(normalized)
		}
	}
	if (paths.length === 0) {
		return {
			ok: false,
			reason: "paths was provided but empty after sanitizing; refusing to merge the whole workspace by accident. Omit paths to merge everything, or list repo-relative files/directories.",
		}
	}
	return { ok: true, paths }
}

export function fileMatchesMergePaths(file: string, paths: string[]): boolean {
	if (paths.length === 0) {
		return true
	}
	const posix = file.replace(/\\/g, "/")
	return paths.some((filter) => posix === filter || posix.startsWith(`${filter}/`))
}
