import type OpenAI from "openai"

export default {
	type: "function",
	function: {
		name: "workspace_merge",
		description:
			"The only workspace change tool. Merge a parallel workspace branch back into the parent branch, optionally only selected repo-relative paths, optionally switch this conversation first, optionally delete the old worktree, or undo the last successful merge of that workspace. Dispatch does not auto-merge; the parent must call this after reviewing subagent results. Auto-commits pending workspace changes; never dirties the user's checkout. On conflict the merge aborts and returns the conflicted files. Parent agents undo a completed merge with undo:true and the workspace name. paths:null (or omitting paths) is a FULL merge of every file in that worktree — not a filter, not 'skip leftover files'. To merge only some files, paths MUST be a non-empty array such as [\"src/keep.ts\"]. Saying 'only merge keep-y' while passing paths:null still merges leftover files. Empty [] is rejected. paths and delete_after are mutually exclusive.",
		parameters: {
			type: "object",
			properties: {
				name: {
					type: "string",
					description: "Workspace name or path to merge. Use the current worktree name when leaving it.",
				},
				delete_after: {
					type: ["boolean", "null"],
					description:
						"Remove the workspace worktree after a successful full merge (branch is kept). Must be omitted or false when paths is set, because remaining files would be lost.",
				},
				switch_to: {
					type: ["string", "null"],
					description:
						'Optional destination for this conversation before merge. Use "main" for the parent repo, or another workspace name/path. Valid targets ONLY: "main", a registered workspace name, or an existing absolute path. Never pass literal "null"; omit the parameter instead.',
				},
				undo: {
					type: ["boolean", "null"],
					description:
						"Set true to reverse the last successful merge of this workspace into the parent branch.",
				},
				paths: {
					type: ["array", "null"],
					description:
						"Whitelist of repo-relative files or directories to merge. Unlisted files stay in the worktree. HARD RULE: paths:null and omitting paths both mean FULL merge of every file — they are NOT a way to skip leftovers. To merge only keep-y.txt, pass [\"EXTRA/subagent-live-test/keep-y.txt\"], never null. Empty [] is rejected (fail-closed). Mutually exclusive with delete_after.",
					items: { type: "string" },
				},
			},
			required: ["name"],
			additionalProperties: false,
		},
	},
} satisfies OpenAI.Chat.ChatCompletionTool
