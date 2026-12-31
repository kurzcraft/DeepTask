import * as fs from "fs"
import * as os from "os"
import * as path from "path"

export const LAST_NEW_CONVERSATION_FILENAME = "last-new-conversation.json"

export type LastNewConversationRecord = {
	id: string
	folderPath: string
	workspacePath?: string
	createdAt: number
}

export function deeptaskDir(home = os.homedir()): string {
	return process.env.DEEPTASK_DIR?.trim() || path.join(home, ".deeptask")
}

export function lastNewConversationPath(home = os.homedir()): string {
	return path.join(deeptaskDir(home), LAST_NEW_CONVERSATION_FILENAME)
}

export function writeLastNewConversation(
	record: { id: string; folderPath: string; workspacePath?: string },
	home = os.homedir(),
): string {
	const dir = deeptaskDir(home)
	fs.mkdirSync(dir, { recursive: true })
	const payload: LastNewConversationRecord = {
		id: record.id,
		folderPath: record.folderPath,
		createdAt: Date.now(),
		...(record.workspacePath ? { workspacePath: record.workspacePath } : {}),
	}
	const filePath = lastNewConversationPath(home)
	fs.writeFileSync(filePath, `${JSON.stringify(payload, null, 2)}\n`, "utf8")
	return filePath
}
