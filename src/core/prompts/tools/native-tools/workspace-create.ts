import type OpenAI from "openai"

export default {
	type: "function",
	function: {
		name: "workspace_create",
		description:
			"Create an isolated git workspace (worktree on its own branch from the current folder) for write-heavy work that must not share this cwd. Calling this MOVES the current conversation. Occupancy does not relocate later conversations. Only call this when the user prompt asks for a private worktree.",
		parameters: {
			type: "object",
			properties: {
				name: {
					type: ["string", "null"],
					description: "Short workspace name; auto-generated from task_description when omitted",
				},
				task_description: {
					type: ["string", "null"],
					description: "What the workspace will be used for",
				},
			},
			additionalProperties: false,
		},
	},
} satisfies OpenAI.Chat.ChatCompletionTool
