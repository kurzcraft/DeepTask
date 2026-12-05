import type OpenAI from "openai"
import { SUBAGENT_DEPENDENCY_REUSE_INSTRUCTIONS } from "../../sections/subagent-workspace" // kilocode_change

const DESCRIPTION = `Dispatch self-contained subtasks as isolated subagents (THE default subtask tool — the new_task tool was removed). Each subagent is a full agent with its own conversation, integrated terminal, and file access; the parent BLOCKS until every dispatched subagent finishes, then receives all results. When the user says "subtask"/子任务 or wants ONE clean-context task (single independent review, isolated analysis), pass a single-element tasks array. Use a multi-element array (2+) only for genuinely independent subtasks that can run in parallel. A subagent may itself dispatch further subagents with dispatch_subagents (nesting is unbounded) when its own work decomposes into independent pieces. Workspace rule: every subagent gets its own isolated git workspace by DEFAULT — set needs_workspace:false ONLY for pure read-only tasks (analysis/review/search) so parallel reads stay light; decide by whether the subagent writes files. Strict schema: every per-subtask field is required but nullable — pass null to inherit the parent for label, mode, provider_profile, model_id, and workspace. Never invent a provider_profile or model_id; never copy one from another profile unless the user named that exact id. needs_workspace: null means the default isolated workspace. Merge write-bearing workspace branches afterwards with workspace_merge. Subagent tools (including execute_command) use that subagent's assigned cwd, not the parent or UI global cwd; subagents must not migrate themselves back to main — the parent merges. ${SUBAGENT_DEPENDENCY_REUSE_INSTRUCTIONS}`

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
									"Pass null for the default isolated git workspace. Set false ONLY for pure read-only tasks (analysis/review/search) so parallel reads stay light.",
							},
							workspace: {
								type: ["string", "null"],
								description:
									"Name of an existing workspace to run in. Occupancy does not fork a busy workspace. Pass null unless the user prompt names that workspace.",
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
