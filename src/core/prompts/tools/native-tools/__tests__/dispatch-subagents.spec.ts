import type OpenAI from "openai"

import dispatchSubagents from "../dispatch-subagents"

type FunctionTool = OpenAI.Chat.ChatCompletionTool & { type: "function" }

const getFunctionDef = (tool: OpenAI.Chat.ChatCompletionTool) => (tool as FunctionTool).function

describe("dispatch_subagents native schema", () => {
	it("requires nullable inherit fields and forbids inventing provider/model ids", () => {
		const definition = getFunctionDef(dispatchSubagents)
		const schema = definition.parameters as {
			properties: {
				tasks: {
					items: {
						properties: {
							task: { type: string }
							label: { type: string[] }
							mode: { type: string[] }
							provider_profile: { type: string[]; description: string }
							model_id: { type: string[]; description: string }
							needs_workspace: { type: string[] }
							workspace: { type: string[] }
						}
						required: string[]
					}
				}
			}
			required: string[]
		}
		const item = schema.properties.tasks.items
		const description = definition.description ?? ""

		expect(definition.strict).toBe(true)
		expect(schema.required).toEqual(["tasks"])
		expect(item.required).toEqual([
			"task",
			"label",
			"mode",
			"provider_profile",
			"model_id",
			"needs_workspace",
			"workspace",
		])
		expect(item.properties.label.type).toEqual(["string", "null"])
		expect(item.properties.mode.type).toEqual(["string", "null"])
		expect(item.properties.provider_profile.type).toEqual(["string", "null"])
		expect(item.properties.model_id.type).toEqual(["string", "null"])
		expect(item.properties.needs_workspace.type).toEqual(["boolean", "null"])
		expect(item.properties.workspace.type).toEqual(["string", "null"])
		expect(description.toLowerCase()).toContain("pass null to inherit the parent")
		expect(description).toContain("Never invent a provider_profile or model_id")
		expect(item.properties.provider_profile.description).toContain("Pass null to inherit")
		expect(item.properties.model_id.description).toContain("Never guess or copy")
	})
})
