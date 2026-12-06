import { fileMatchesMergePaths, normalizeMergePathSpecs } from "../mergePaths"

describe("normalizeMergePathSpecs", () => {
	test("omitted or null means merge the whole workspace", () => {
		expect(normalizeMergePathSpecs(undefined)).toEqual({ ok: true, paths: [] })
		expect(normalizeMergePathSpecs(null)).toEqual({ ok: true, paths: [] })
	})

	test("keeps unique repo-relative files and directories", () => {
		expect(normalizeMergePathSpecs(["src/keep.ts", "src/keep.ts", "src/auth/"])).toEqual({
			ok: true,
			paths: ["src/keep.ts", "src/auth"],
		})
	})

	test("refuses an empty list so it cannot silently become a full merge", () => {
		const result = normalizeMergePathSpecs([])
		expect(result.ok).toBe(false)
		if (!result.ok) {
			expect(result.reason).toContain("empty")
		}
	})

	test("refuses traversal, absolute paths, and git internals", () => {
		expect(normalizeMergePathSpecs(["../secret"]).ok).toBe(false)
		expect(normalizeMergePathSpecs(["/etc/passwd"]).ok).toBe(false)
		expect(normalizeMergePathSpecs(["C:\\Windows\\file.ts"]).ok).toBe(false)
		expect(normalizeMergePathSpecs([".git/config"]).ok).toBe(false)
	})
})

describe("fileMatchesMergePaths", () => {
	test("empty filter matches every file (full merge)", () => {
		expect(fileMatchesMergePaths("src/a.ts", [])).toBe(true)
	})

	test("matches a file or anything under a selected directory", () => {
		expect(fileMatchesMergePaths("src/keep.ts", ["src/keep.ts"])).toBe(true)
		expect(fileMatchesMergePaths("src/auth/login.ts", ["src/auth"])).toBe(true)
		expect(fileMatchesMergePaths("src/skip.ts", ["src/keep.ts"])).toBe(false)
		expect(fileMatchesMergePaths("src/auth2.ts", ["src/auth"])).toBe(false)
	})
})
