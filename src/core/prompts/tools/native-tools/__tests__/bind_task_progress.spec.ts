import type OpenAI from "openai"

import bindTaskProgress from "../bind_task_progress"

type FunctionTool = OpenAI.Chat.ChatCompletionTool & { type: "function" }

const getFunctionDef = (tool: OpenAI.Chat.ChatCompletionTool) => (tool as FunctionTool).function

describe("bind_task_progress native schema", () => {
	it("requires path and tells the model to pass null instead of omitting it", () => {
		const definition = getFunctionDef(bindTaskProgress)
		const schema = definition.parameters as {
			properties: {
				path: { type: string[]; description: string }
			}
			required: string[]
		}

		const description = definition.description ?? ""
		expect(definition.strict).toBe(true)
		expect(schema.required).toEqual(["path"])
		expect(schema.properties.path.type).toEqual(["string", "null"])
		expect(description).toContain("pass path: null")
		expect(description).toContain("Do not omit the field")
		expect(description.toLowerCase()).not.toContain("omit path")
		expect(schema.properties.path.description).toContain("Pass null")
		expect(schema.properties.path.description).toContain("Do not omit this field")
	})
})
