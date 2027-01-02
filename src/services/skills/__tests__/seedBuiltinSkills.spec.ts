import * as fs from "fs/promises"
import * as os from "os"
import * as path from "path"
import * as vscode from "vscode"

import { seedBuiltinSkills } from "../seedBuiltinSkills"

const { mockGetGlobalRooDirectory } = vi.hoisted(() => ({
	mockGetGlobalRooDirectory: vi.fn(),
}))

vi.mock("../../roo-config", () => ({
	getGlobalRooDirectory: () => mockGetGlobalRooDirectory(),
}))

describe("seedBuiltinSkills", () => {
	let tmp: string
	let globalSkillsDir: string
	let extRoot: string

	beforeEach(async () => {
		tmp = await fs.mkdtemp(path.join(os.tmpdir(), "seed-builtin-skills-"))
		globalSkillsDir = path.join(tmp, ".deeptask", "skills")
		extRoot = path.join(tmp, "extension")
		mockGetGlobalRooDirectory.mockReturnValue(path.join(tmp, ".deeptask"))
	})

	afterEach(async () => {
		await fs.rm(tmp, { recursive: true, force: true })
	})

	function contextWith(root: string): vscode.ExtensionContext {
		return { extensionUri: { fsPath: root } } as vscode.ExtensionContext
	}

	async function writeBuiltinSkill(root: string, skillName: string, body: string): Promise<string> {
		const skillDir = path.join(root, "defaults", "skills", skillName)
		await fs.mkdir(path.join(skillDir, "scripts"), { recursive: true })
		await fs.writeFile(path.join(skillDir, "SKILL.md"), body, "utf8")
		await fs.writeFile(path.join(skillDir, "scripts", "self_wake.py"), "print('wake')\n", "utf8")
		return skillDir
	}

	it("copies bundled skills into the global skills dir when missing", async () => {
		await writeBuiltinSkill(
			extRoot,
			"deeptask-self-wake",
			"---\nname: deeptask-self-wake\ndescription: close-trigger template\n---\n",
		)

		await seedBuiltinSkills(contextWith(extRoot))

		const seeded = path.join(globalSkillsDir, "deeptask-self-wake", "SKILL.md")
		const script = path.join(globalSkillsDir, "deeptask-self-wake", "scripts", "self_wake.py")
		expect(await fs.readFile(seeded, "utf8")).toContain("close-trigger template")
		expect(await fs.readFile(script, "utf8")).toContain("print('wake')")
	})

	it("does not overwrite an existing user skill directory", async () => {
		await writeBuiltinSkill(
			extRoot,
			"deeptask-self-wake",
			"---\nname: deeptask-self-wake\ndescription: bundled\n---\n",
		)
		const userDir = path.join(globalSkillsDir, "deeptask-self-wake")
		await fs.mkdir(userDir, { recursive: true })
		await fs.writeFile(path.join(userDir, "SKILL.md"), "user-owned\n", "utf8")

		await seedBuiltinSkills(contextWith(extRoot))

		expect(await fs.readFile(path.join(userDir, "SKILL.md"), "utf8")).toBe("user-owned\n")
	})

	it("reads dist/defaults/skills when the packaged layout is used", async () => {
		const distRoot = path.join(extRoot, "dist")
		await writeBuiltinSkill(
			distRoot,
			"deeptask-self-wake",
			"---\nname: deeptask-self-wake\ndescription: packaged\n---\n",
		)

		await seedBuiltinSkills(contextWith(extRoot))

		expect(await fs.readFile(path.join(globalSkillsDir, "deeptask-self-wake", "SKILL.md"), "utf8")).toContain(
			"packaged",
		)
	})

	it("ships universe-memory with show --id and search --query", async () => {
		const skillRoot = path.resolve(__dirname, "../../../defaults/skills/universe-memory")
		const script = await fs.readFile(path.join(skillRoot, "universe_memory.py"), "utf8")
		const skill = await fs.readFile(path.join(skillRoot, "SKILL.md"), "utf8")
		expect(script).toContain('subparsers.add_parser("show")')
		expect(script).toContain('show_parser.add_argument("--id"')
		expect(script).toContain('search_parser.add_argument("--query"')
		expect(skill).toContain("show --id")
		expect(skill).toContain("search --query")
	})

	it("ships chrome-devtools-mcp-cli without machine-local paths", async () => {
		const skillRoot = path.resolve(__dirname, "../../../defaults/skills/chrome-devtools-mcp-cli")
		const forbidden = ["/home/kurz", "/media/kurz", "AgentMCPS", "kurz@", "chrome-takeover"]
		const files = ["SKILL.md", "lib/chrome-mcp-client.mjs", "scripts/browser-agent.mjs"]

		for (const rel of files) {
			const body = await fs.readFile(path.join(skillRoot, rel), "utf8")
			for (const needle of forbidden) {
				expect(body.includes(needle), `${rel} leaked ${needle}`).toBe(false)
			}
		}
	})

	it("ships deeptask-spawn-agent as a sibling-conversation skill, not a subagent", async () => {
		const skillRoot = path.resolve(__dirname, "../../../defaults/skills/deeptask-spawn-agent")
		const skill = await fs.readFile(path.join(skillRoot, "SKILL.md"), "utf8")
		const script = await fs.readFile(path.join(skillRoot, "scripts", "spawn_agent.py"), "utf8")
		expect(skill).toContain("deeptask.newConversation")
		expect(skill).toContain("sendConversationMessage")
		expect(skill).toContain("registerMainFolder")
		expect(skill).toContain("dispatch_subagents")
		expect(skill).toMatch(/不是[\s\S]*dispatch_subagents|不要[\s\S]*dispatch_subagents/)
		expect(script).toContain("/newConversation?")
		expect(script).toContain("/sendConversationMessage?")
		expect(script).toContain("refusing --new-window")
	})
})
