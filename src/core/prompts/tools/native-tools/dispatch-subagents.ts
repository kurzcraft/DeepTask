import type OpenAI from "openai"
import { SUBAGENT_DEPENDENCY_REUSE_INSTRUCTIONS } from "../../sections/subagent-workspace" // kilocode_change

const DESCRIPTION = `Dispatch self-contained subtasks as isolated subagents (THE default subtask tool — the new_task tool was removed). Each subagent is a full agent with its own conversation, integrated terminal, and file access; the parent BLOCKS until every dispatched subagent finishes, then receives all results. When the user says "subtask"/子任务 or wants ONE clean-context task (single independent review, isolated analysis), pass a single-element tasks array. Use a multi-element array (2+) only for genuinely independent subtasks that can run in parallel. A subagent may itself dispatch further subagents with dispatch_subagents (nesting is unbounded) when its own work decomposes into independent pieces. Workspace rule: EVERY subagent — read or write — gets a fresh isolated git worktree cloned from the parent folder at dispatch time. needs_workspace and workspace are ignored; always pass null. File writes stay in that subagent's own cwd. Completed workspaces are NOT auto-merged; the parent reviews results and merges with workspace_merge (optional paths: to keep other files out of the parent). HARD RULE: workspace_merge paths:null (or omitting paths) is a FULL merge of every file — not a filter. To merge only some files, paths MUST be a non-empty array such as ["src/keep.ts"]. Undo a merge with workspace_merge undo:true. Strict schema: every per-subtask field is required but nullable — pass null to inherit the parent for label, mode, provider_profile, model_id, and workspace. Never invent a provider_profile or model_id; never copy one from another profile unless the user named that exact id. Subagent tools (including execute_command) use that subagent's assigned cwd, not the parent or UI global cwd; subagents must not migrate themselves back to main. ${SUBAGENT_DEPENDENCY_REUSE_INSTRUCTIONS}`

const SUBAGENT_ITEM_REQUIRED = [
	"task",
	"label",
	"mode",
	"provider_profile",
	"model_id",
	"needs_workspace",
	"workspace",
] as const

export default {
	type: "function",
	function: {
		name: "dispatch_subagents",
		description: DESCRIPTION,
		strict: true,
		parameters: {
			type: "object",
			properties: {
				tasks: {
					type: "array",
					minItems: 1,
					maxItems: 5,
					description: "Subagent specs to run in parallel",
					items: {
						type: "object",
						properties: {
							task: {
								type: "string",
								description: "Complete, self-contained instructions including all needed context",
							},
							label: {
								type: ["string", "null"],
								description: "Short display name for the subagent. Pass null when no label is needed.",
							},
							mode: {
								type: ["string", "null"],
								description:
									"Mode slug for the subagent (e.g. 'code', 'ask', 'architect'). Pass null to inherit the parent's mode.",
							},
							provider_profile: {
								type: ["string", "null"],
								description:
									"Provider profile name for the subagent. Pass null to inherit the parent's provider configuration. Never invent a profile name.",
							},
							model_id: {
								type: ["string", "null"],
								description:
									"Model ID to use within provider_profile. Pass null to keep the inherited/profile saved model. Never guess or copy an ID from another profile.",
							},
							needs_workspace: {
								type: ["boolean", "null"],
								description:
									"Ignored. Every subagent gets a fresh isolated git worktree. Always pass null.",
							},
							workspace: {
								type: ["string", "null"],
								description:
									"Ignored. Every subagent gets a new worktree cloned from the parent folder. Always pass null.",
							},
						},
						required: [...SUBAGENT_ITEM_REQUIRED],
						additionalProperties: false,
					},
				},
			},
			required: ["tasks"],
			additionalProperties: false,
		},
	},
} satisfies OpenAI.Chat.ChatCompletionTool
