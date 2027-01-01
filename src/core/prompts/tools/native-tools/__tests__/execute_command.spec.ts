import type OpenAI from "openai"

import executeCommandTool from "../execute_command"
import { getNativeTools } from "../index"

type FunctionTool = OpenAI.Chat.ChatCompletionTool & { type: "function" }

const getFunctionDef = (tool: OpenAI.Chat.ChatCompletionTool) => (tool as FunctionTool).function

describe("execute_command native schema", () => {
	it("requires purpose as a non-empty JSON string", () => {
		const definition = getFunctionDef(executeCommandTool)
		const schema = definition.parameters as {
			properties: {
				command: { type: string }
				cwd: { type: string[] }
				purpose: { type: string; minLength: number }
			}
			required: string[]
		}

		expect(schema.required).toEqual(["command", "cwd", "purpose"])
		expect(schema.properties.purpose.type).toBe("string")
		expect(schema.properties.purpose.minLength).toBe(1)
		expect(schema.properties.cwd.type).toEqual(["string", "null"])
		expect(definition.description).toContain("ALWAYS emit purpose as a JSON string")
		expect(definition.description).toContain("Never send JSON null")
	})

	it("includes execute_command in the native tool list", () => {
		const toolNames = getNativeTools().map((tool) => getFunctionDef(tool).name)

		expect(toolNames).toContain("execute_command")
	})
})
