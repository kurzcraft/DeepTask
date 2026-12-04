// kilocode_change - new file
import { afterEach, describe, expect, it } from "vitest"
import * as fs from "fs/promises"
import * as os from "os"
import * as path from "path"
import {
	readUiMessagesPage,
	uiMessagePageIndexPath,
	UiMessagePageError,
	UI_MESSAGE_PAGE_LIMITS,
} from "../uiMessagesPage"

describe("readUiMessagesPage", () => {
	let directory = ""
	let sourcePath = ""
	let sourceText = ""

	async function setup(value: unknown[]) {
		directory = await fs.mkdtemp(path.join(os.tmpdir(), "ui-message-page-"))
		sourcePath = path.join(directory, "ui_messages.json")
		sourceText = JSON.stringify(value)
		await fs.writeFile(sourcePath, sourceText)
	}

	afterEach(async () => {
		if (directory) await fs.rm(directory, { recursive: true, force: true })
	})

	it("indexes exact UTF-8 byte ranges across tiny chunks and paginates without gaps", async () => {
		const messages = Array.from({ length: 13 }, (_, i) => ({
			index: i,
			text: `汉字😀-${i}-\\\"-\\\\-${"界".repeat(5)}`,
		}))
		await setup(messages)
		const first = await readUiMessagesPage<(typeof messages)[number]>(sourcePath, {
			maxRows: 4,
			chunkBytes: 7,
		})
		expect(first.records).toEqual(messages.slice(0, 4))
		expect(first.bytesRead).toBe(
			messages.slice(0, 4).reduce((sum, message) => sum + Buffer.byteLength(JSON.stringify(message)), 0),
		)
		const second = await readUiMessagesPage<(typeof messages)[number]>(sourcePath, {
			anchorIndex: first.nextAnchorIndex!,
			maxRows: 4,
			chunkBytes: 3,
		})
		const last = await readUiMessagesPage<(typeof messages)[number]>(sourcePath, {
			anchorIndex: 12,
			direction: "backward",
			maxRows: 5,
			chunkBytes: 5,
		})
		expect(second.nextAnchorIndex).toBe(8)
		expect([...first.records, ...second.records, ...last.records]).toEqual(messages)
		expect(last.records).toEqual(messages.slice(-5))
		expect(await fs.readFile(sourcePath, "utf8")).toBe(sourceText)
		expect((await fs.stat(uiMessagePageIndexPath(sourcePath))).size).toBeGreaterThan(0)
	})

	it("enforces row and page byte caps, including a single record that cannot fit", async () => {
		const messages = [{ n: 1, text: "小" }, { n: 2, text: "x".repeat(80) }, { n: 3 }]
		await setup(messages)
		const capped = await readUiMessagesPage(sourcePath, {
			maxRows: UI_MESSAGE_PAGE_LIMITS.maxRows + 10,
			maxPageBytes: 40,
		})
		expect(capped.records).toEqual([messages[0]])
		const single = await readUiMessagesPage(sourcePath, { anchorIndex: 1, maxRows: 1 })
		expect(single.records).toEqual([messages[1]])
		await expect(readUiMessagesPage(sourcePath, { anchorIndex: 1, maxPageBytes: 40 })).rejects.toMatchObject({
			code: "PAGE_TOO_SMALL",
		})
		await expect(readUiMessagesPage(sourcePath, { anchorIndex: 1, maxRecordBytes: 20 })).rejects.toMatchObject({
			code: "RECORD_TOO_LARGE",
		})
	})

	it("rejects an oversized row while building instead of buffering or parsing it", async () => {
		await setup([{ text: "z".repeat(UI_MESSAGE_PAGE_LIMITS.maxRecordBytes + 1) }])
		await expect(readUiMessagesPage(sourcePath, { chunkBytes: 31 })).rejects.toBeInstanceOf(UiMessagePageError)
		expect(await fs.stat(uiMessagePageIndexPath(sourcePath)).catch(() => undefined)).toBeUndefined()
	})

	it("rebuilds missing, malformed, and stale indexes without changing the source", async () => {
		await setup([
			{ n: 1, text: "第一" },
			{ n: 2, text: "第二" },
		])
		await readUiMessagesPage(sourcePath)
		const indexPath = uiMessagePageIndexPath(sourcePath)
		await fs.writeFile(indexPath, "broken")
		expect((await readUiMessagesPage(sourcePath)).records).toEqual(JSON.parse(sourceText))
		await fs.appendFile(sourcePath, " ")
		sourceText += " "
		expect((await readUiMessagesPage(sourcePath)).records).toEqual(JSON.parse(sourceText))
		expect(await fs.readFile(sourcePath, "utf8")).toBe(sourceText)
	})
})
