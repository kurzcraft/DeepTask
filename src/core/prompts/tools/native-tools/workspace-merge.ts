import type OpenAI from "openai"

export default {
	type: "function",
	function: {
		name: "workspace_merge",
		description:
			"The only workspace change tool. Merge a parallel workspace branch back into the main branch, optionally switch this conversation to another path first, optionally delete the old worktree, or undo the last auto-merge of that workspace. The current conversation may leave a workspace it occupies. Auto-commits pending workspace changes; never dirties the user's checkout. On conflict the merge aborts and returns the conflicted files. Parent agents undo a completed subagent merge with undo:true and the workspace name.",
		parameters: {
			type: "object",
			properties: {
				name: {
					type: "string",
					description: "Workspace name or path to merge. Use the current worktree name when leaving it.",
				},
				delete_after: {
					type: ["boolean", "null"],
					description: "Remove the workspace worktree after a successful merge (branch is kept)",
				},
				switch_to: {
					type: ["string", "null"],
					description:
						'Optional destination for this conversation before merge. Use "main" for the parent repo, or another workspace name/path. Valid targets ONLY: "main", a registered workspace name, or an existing absolute path. Never pass literal "null"; omit the parameter instead.',
				},
				undo: {
					type: ["boolean", "null"],
					description:
						"Set true to reverse the last successful merge of this workspace into the parent branch. Parent agents use this to undo any auto-merged subagent workspace.",
				},
			},
			required: ["name"],
			additionalProperties: false,
		},
	},
} satisfies OpenAI.Chat.ChatCompletionTool
