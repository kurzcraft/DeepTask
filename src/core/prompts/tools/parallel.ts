/**
 * Tool descriptions for parallel subagents & workspaces (kilocode_change - new files)
 */

import { SUBAGENT_DEPENDENCY_REUSE_INSTRUCTIONS } from "../sections/subagent-workspace"

export function getDispatchSubagentsDescription(enabled: boolean | undefined): string | undefined {
	if (enabled === false) {
		return undefined
	}
	return `## dispatch_subagents
Description: Dispatch self-contained subtasks as isolated subagents — this is THE default subtask tool (the new_task tool was removed in 9.2.4). Each subagent is a full agent with its own conversation, integrated terminal, and file access; the parent task BLOCKS until every dispatched subagent finishes, then receives all of their results at once. When the user says "subtask"/子任务 or wants a SINGLE clean-context task (one independent review, one isolated analysis), pass a single-element tasks array — that is the default path. Use a multi-element array (2+) only for genuinely independent chunks of work (e.g., "implement feature A" + "write tests for B" + "investigate C") that can run simultaneously. A subagent may itself dispatch further subagents with dispatch_subagents (nesting is unbounded) when its own work decomposes into independent pieces.

Workspace rules (write-conflict prevention):
- Occupancy does NOT move conversations. Sibling chats stay on the requested folder/workspace unless the user prompt or an explicit workspace_create says otherwise.
- EVERY subagent — read or write — gets a fresh isolated git worktree cloned from the parent folder at dispatch time. Do not pass a workspace name; needs_workspace and workspace are ignored.
- File writes stay in that subagent's own cwd. The parent auto-merges every completed workspace back into the parent repo. Undo any one merge with workspace_merge undo:true name:"<workspace>".
- Subagent tools (including execute_command) use that subagent's assigned cwd, not the parent or UI global cwd. Subagents must not migrate themselves back to main; the parent merges.
- ${SUBAGENT_DEPENDENCY_REUSE_INSTRUCTIONS}

Parameters:
- tasks: (required) JSON array of subagent specs (single-element array for one subtask — the default), each object:
  - task: (required) Complete, self-contained instructions for the subagent. Include all needed context — subagents cannot see this conversation.
  - label: (optional) Short display name.
  - mode: (optional) Mode slug for the subagent (e.g. "code", "ask", "architect"); defaults to the parent's mode.
  - provider_profile: (optional) Provider profile name for the subagent; defaults to the parent's provider configuration.
  - model_id: (optional) Model ID within provider_profile; defaults to the profile's saved model.
  - needs_workspace: (optional, ignored) Always isolated. Pass null.
  - workspace: (optional, ignored) Always a new worktree. Pass null.

Usage:
<dispatch_subagents>
<tasks>
[
  {"task": "Implement X end to end, run tests, and summarize", "label": "impl-x", "needs_workspace": null, "workspace": null},
  {"task": "Read src/a.ts and report the public API", "label": "audit-a", "needs_workspace": null, "workspace": null}
]
</tasks>
</dispatch_subagents>`
}

export function getWorkspaceStatusDescription(enabled: boolean | undefined): string | undefined {
	if (enabled === false) {
		return undefined
	}
	return `## workspace_status
	Description: List all parallel agent workspaces with their status (available / busy / merged / conflicted), git branch, dirty files, occupancy by conversations/subagents, and how far each is ahead of the main branch. ALWAYS call this before dispatching a subagent into an existing workspace or merging. Occupancy is informational only; it does not create a sibling worktree. Isolation is the user prompt or an explicit workspace_create.

Parameters: none

Usage:
<workspace_status>
</workspace_status>`
}

export function getWorkspaceCreateDescription(enabled: boolean | undefined): string | undefined {
	if (enabled === false) {
		return undefined
	}
	return `## workspace_create
	Description: Create a new isolated git workspace (a git worktree on its own branch based on the current folder) for write-heavy work that must not share the current cwd. Calling this MOVES the current conversation into that worktree. Occupancy does not relocate later conversations. Only call this when the user prompt asks for a private worktree. The workspace is claimed until you merge it.

Parameters:
- name: (optional) Short workspace name; auto-generated from the description when omitted.
- task_description: (optional) What the workspace will be used for (used for the default name).

Usage:
<workspace_create>
<name>refactor-auth</name>
<task_description>Refactor the auth module</task_description>
</workspace_create>`
}

export function getWorkspaceMergeDescription(enabled: boolean | undefined): string | undefined {
	if (enabled === false) {
		return undefined
	}
	return `## workspace_merge
Description: The only workspace change tool. Merge a parallel workspace's branch back into the main branch, optionally switch this conversation first, optionally delete the old worktree, or undo the last auto-merge of that workspace. Use this to merge leftover worktrees or to undo a completed subagent merge; dispatch already auto-merges on completion. Pending changes are auto-committed first. The user's checkout is never dirtied. On conflict the merge aborts and returns the conflicted files.

Parameters:
- name: (required) Workspace name or path to merge.
- delete_after: (optional, default false) Remove the workspace worktree after a successful merge (the branch is kept).
- switch_to: (optional) Move this conversation first. Use "main" for the parent repo, or another workspace name/path. Valid targets ONLY: "main", a registered workspace name, or an existing absolute path. Never pass literal "null"; omit the parameter instead.
- undo: (optional) Set true to reverse the last successful merge of this workspace into the parent branch.

Usage:
<workspace_merge>
<name>refactor-auth</name>
<switch_to>main</switch_to>
<delete_after>true</delete_after>
</workspace_merge>`
}
