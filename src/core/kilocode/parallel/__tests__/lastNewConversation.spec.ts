// npx vitest core/kilocode/parallel/__tests__/lastNewConversation.spec.ts

import * as fs from "fs"
import * as os from "os"
import * as path from "path"

import { lastNewConversationPath, writeLastNewConversation } from "../lastNewConversation"

describe("writeLastNewConversation", () => {
	const prevDir = process.env.DEEPTASK_DIR

	afterEach(() => {
		if (prevDir === undefined) {
			delete process.env.DEEPTASK_DIR
		} else {
			process.env.DEEPTASK_DIR = prevDir
		}
	})

	test("writes id to DEEPTASK_DIR/last-new-conversation.json", () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "deeptask-last-new-"))
		process.env.DEEPTASK_DIR = dir
		const filePath = writeLastNewConversation({
			id: "cv-empty",
			folderPath: "/repo",
			workspacePath: "/repo",
		})
		expect(filePath).toBe(lastNewConversationPath())
		const payload = JSON.parse(fs.readFileSync(filePath, "utf8")) as {
			id: string
			folderPath: string
			workspacePath?: string
			createdAt: number
		}
		expect(payload.id).toBe("cv-empty")
		expect(payload.folderPath).toBe("/repo")
		expect(payload.workspacePath).toBe("/repo")
		expect(payload.createdAt).toBeGreaterThan(0)
	})
})
