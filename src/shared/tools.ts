import { Anthropic } from "@anthropic-ai/sdk"

import type {
	ClineAsk,
	ToolProgressStatus,
	ToolGroup,
	ToolName,
	FileEntry,
	BrowserActionParams,
	GenerateImageParams,
} from "@roo-code/types"

export type ToolResponse = string | Array<Anthropic.TextBlockParam | Anthropic.ImageBlockParam>

export type AskApproval = (
	type: ClineAsk,
	partialMessage?: string,
	progressStatus?: ToolProgressStatus,
	forceApproval?: boolean,
) => Promise<boolean>

export type HandleError = (action: string, error: Error) => Promise<void>

export type PushToolResult = (content: ToolResponse) => void

export type RemoveClosingTag = (tag: ToolParamName, content?: string) => string

export type AskFinishSubTaskApproval = () => Promise<boolean>

export type ToolDescription = () => string

export interface TextContent {
	type: "text"
	content: string
	partial: boolean
}

export const toolParamNames = [
	"command",
	"path",
	"content",
	"regex",
	"file_pattern",
	"recursive",
	"action",
	"url",
	"coordinate",
	"text",
	"server_name",
	"tool_name",
	"arguments",
	"uri",
	"question",
	"result",
	"diff",
	"mode_slug",
	"reason",
	"profile_name",
	"model_id",
	"line",
	"mode",
	"message",
	"cwd",
	"purpose", // kilocode_change: execute_command left-rail / wait-vs-background
	"follow_up",
	"task",
	"size",
	"search",
	"replace",
	"use_regex",
	"ignore_case",
	// kilocode_change start
	"title",
	"description",
	"target_file",
	"instructions",
	"code_edit",
	"old_str",
	"new_str",
	// kilocode_change end
	"query",
	"args",
	"start_line",
	"end_line",
	"todos",
	"prompt",
	"image",
	// kilocode_change start: agent-managed provider profiles
	"settings", // manage_provider_profile raw settings JSON
	"new_name", // manage_provider_profile rename target
	"reasoning_effort", // manage_provider_profile reasoning level
	"provider", // manage_provider_profile apiProvider
	"api_key", // manage_provider_profile credential
	"base_url", // manage_provider_profile endpoint
	// kilocode_change end
	// kilocode_change start: agent-managed modes
	"role_definition", // manage_mode role definition
	"when_to_use", // manage_mode usage hint
	"custom_instructions", // manage_mode extra instructions
	"groups", // manage_mode tool groups JSON
	"icon_name", // manage_mode icon
	"copy_from", // manage_mode copy source slug
	"switch_after", // manage_mode immediate-switch flag
	// kilocode_change end
	"files", // Native protocol parameter for read_file
	"operations", // search_and_replace parameter for multiple operations
	"patch", // apply_patch parameter
	"file_path", // search_replace and edit_file parameter
	"old_string", // search_replace and edit_file parameter
	"new_string", // search_replace and edit_file parameter
	"expected_replacements", // edit_file parameter for multiple occurrences
	// kilocode_change start: parallel subagents & workspaces
	"tasks", // dispatch_subagents parameter (JSON array of subagent specs)
	"name", // workspace_create / workspace_merge parameter
	"task_description", // workspace_create parameter
	"delete_after", // workspace_merge parameter
	"switch_to", // workspace_merge: switch this conversation before/while merging
	"undo", // workspace_merge: reverse the last successful merge of this workspace
	"paths", // workspace_merge: optional repo-relative files/directories to merge
	// kilocode_change end
	// kilocode_change start: agent-managed modes
	"slug", // manage_mode target slug
	// kilocode_change end
] as const

export type ToolParamName = (typeof toolParamNames)[number]

export type ToolProtocol = "xml" | "native"

/**
 * Type map defining the native (typed) argument structure for each tool.
 * Tools not listed here will fall back to `any` for backward compatibility.
 */
export type NativeToolArgs = {
	access_mcp_resource: { server_name: string; uri: string }
	read_file: { files: FileEntry[] }
	attempt_completion: { result: string }
	execute_command: { command: string; cwd?: string; purpose?: string }
	apply_diff: { path: string; diff: string }
	search_and_replace: { path: string; operations: Array<{ search: string; replace: string }> }
	search_replace: { file_path: string; old_string: string; new_string: string }
	edit_file: { file_path: string; old_string: string; new_string: string; expected_replacements?: number }
	// kilocode_change start: Fast Apply
	fast_edit_file: { target_file: string; instructions: string; code_edit: string }
	// kilocode_change end
	apply_patch: { patch: string }
	ask_followup_question: {
		question: string
		follow_up: Array<{ text: string; mode?: string }>
	}
	browser_action: BrowserActionParams
	codebase_search: { query: string; path?: string }
	fetch_instructions: { task: string }
	generate_image: GenerateImageParams
	run_slash_command: { command: string; args?: string }
	search_files: { path: string; regex: string; file_pattern?: string | null }
	switch_mode: { mode_slug: string; reason: string }
	switch_provider_profile: { profile_name: string; model_id?: string; reason: string }
	// kilocode_change start: agent-managed provider profiles
	manage_provider_profile: {
		action: "list" | "create" | "update" | "set_reasoning" | "rename"
		profile_name?: string
		new_name?: string
		provider?: string
		model_id?: string
		api_key?: string
		base_url?: string
		reasoning_effort?: string
		settings?: string | Record<string, unknown> | null
		reason?: string
	}
	// kilocode_change end
	// kilocode_change start: agent-managed modes
	manage_mode: {
		action: "list" | "create" | "copy" | "update" | "switch" | "delete"
		slug?: string
		name?: string
		role_definition?: string
		when_to_use?: string
		description?: string
		custom_instructions?: string
		groups?: string
		icon_name?: string
		copy_from?: string
		switch_after?: string
		reason?: string
	}
	// kilocode_change end
	bind_task_progress: { path?: string }
	update_todo_list: { path?: string; todos?: string }
	use_mcp_tool: { server_name: string; tool_name: string; arguments?: Record<string, unknown> }
	write_to_file: { path: string; content: string }
	// kilocode_change start: parallel subagents & workspaces
	dispatch_subagents: {
		tasks: Array<{
			task: string
			label?: string | null
			mode?: string | null
			provider_profile?: string | null
			model_id?: string | null
			needs_workspace?: boolean | null
			workspace?: string | null
		}>
	}
	workspace_status: Record<string, never>
	workspace_create: { name?: string; task_description?: string }
	workspace_merge: {
		name: string
		delete_after?: boolean
		switch_to?: string
		undo?: boolean
		paths?: string[] | null
	}
	// kilocode_change end
	// Add more tools as they are migrated to native protocol
}

/**
 * Generic ToolUse interface that provides proper typing for both protocols.
 *
 * @template TName - The specific tool name, which determines the nativeArgs type
 */
export interface ToolUse<TName extends ToolName = ToolName> {
	type: "tool_use"
	id?: string // Optional ID to track tool calls
	name: TName
	/**
	 * The original tool name as called by the model (e.g. an alias like "edit_file"),
	 * if it differs from the canonical tool name used for execution.
	 * Used to preserve tool names in API conversation history.
	 */
	originalName?: string
	// params is a partial record, allowing only some or none of the possible parameters to be used
	params: Partial<Record<ToolParamName, string>>
	partial: boolean
	toolUseId?: string // kilocode_change
	// nativeArgs is properly typed based on TName if it's in NativeToolArgs, otherwise never
	nativeArgs?: TName extends keyof NativeToolArgs ? NativeToolArgs[TName] : never
}

/**
 * Represents a native MCP tool call from the model.
 * In native mode, MCP tools are called directly with their prefixed name (e.g., "mcp_serverName_toolName")
 * rather than through the use_mcp_tool wrapper. This type preserves the original tool name
 * so it appears correctly in API conversation history.
 */
export interface McpToolUse {
	type: "mcp_tool_use"
	id?: string // Tool call ID from the API
	/** The original tool name from the API (e.g., "mcp_serverName_toolName") */
	name: string
	/** Extracted server name from the tool name */
	serverName: string
	/** Extracted tool name from the tool name */
	toolName: string
	/** Arguments passed to the MCP tool */
	arguments: Record<string, unknown>
	partial: boolean
}

export interface ExecuteCommandToolUse extends ToolUse<"execute_command"> {
	name: "execute_command"
	// Pick<Record<ToolParamName, string>, "command"> makes "command" required, but Partial<> makes it optional
	params: Partial<Pick<Record<ToolParamName, string>, "command" | "cwd">>
}

export interface ReadFileToolUse extends ToolUse<"read_file"> {
	name: "read_file"
	params: Partial<Pick<Record<ToolParamName, string>, "args" | "path" | "start_line" | "end_line" | "files">>
}

export interface FetchInstructionsToolUse extends ToolUse<"fetch_instructions"> {
	name: "fetch_instructions"
	params: Partial<Pick<Record<ToolParamName, string>, "task">>
}

export interface WriteToFileToolUse extends ToolUse<"write_to_file"> {
	name: "write_to_file"
	params: Partial<Pick<Record<ToolParamName, string>, "path" | "content">>
}

// kilocode_change start
export interface DeleteFileToolUse extends ToolUse {
	name: "delete_file"
	params: Partial<Pick<Record<ToolParamName, string>, "path">>
}
// kilocode_change end

export interface CodebaseSearchToolUse extends ToolUse<"codebase_search"> {
	name: "codebase_search"
	params: Partial<Pick<Record<ToolParamName, string>, "query" | "path">>
}

export interface SearchFilesToolUse extends ToolUse<"search_files"> {
	name: "search_files"
	params: Partial<Pick<Record<ToolParamName, string>, "path" | "regex" | "file_pattern">>
}

export interface ListFilesToolUse extends ToolUse<"list_files"> {
	name: "list_files"
	params: Partial<Pick<Record<ToolParamName, string>, "path" | "recursive">>
}

export interface BrowserActionToolUse extends ToolUse<"browser_action"> {
	name: "browser_action"
	params: Partial<Pick<Record<ToolParamName, string>, "action" | "url" | "coordinate" | "text" | "size" | "path">>
}

export interface UseMcpToolToolUse extends ToolUse<"use_mcp_tool"> {
	name: "use_mcp_tool"
	params: Partial<Pick<Record<ToolParamName, string>, "server_name" | "tool_name" | "arguments">>
}

export interface AccessMcpResourceToolUse extends ToolUse<"access_mcp_resource"> {
	name: "access_mcp_resource"
	params: Partial<Pick<Record<ToolParamName, string>, "server_name" | "uri">>
}

export interface AskFollowupQuestionToolUse extends ToolUse<"ask_followup_question"> {
	name: "ask_followup_question"
	params: Partial<Pick<Record<ToolParamName, string>, "question" | "follow_up">>
}

export interface AttemptCompletionToolUse extends ToolUse<"attempt_completion"> {
	name: "attempt_completion"
	params: Partial<Pick<Record<ToolParamName, string>, "result">>
}

export interface SwitchModeToolUse extends ToolUse<"switch_mode"> {
	name: "switch_mode"
	params: Partial<Pick<Record<ToolParamName, string>, "mode_slug" | "reason">>
}

export interface SwitchProviderProfileToolUse extends ToolUse<"switch_provider_profile"> {
	name: "switch_provider_profile"
	params: Partial<Pick<Record<ToolParamName, string>, "profile_name" | "model_id" | "reason">>
}

// kilocode_change start: agent-managed provider profiles
export interface ManageProviderProfileToolUse extends ToolUse<"manage_provider_profile"> {
	name: "manage_provider_profile"
	params: Partial<
		Pick<
			Record<ToolParamName, string>,
			| "action"
			| "profile_name"
			| "new_name"
			| "provider"
			| "model_id"
			| "api_key"
			| "base_url"
			| "reasoning_effort"
			| "settings"
			| "reason"
		>
	>
}
// kilocode_change end

// kilocode_change start: agent-managed modes
export interface ManageModeToolUse extends ToolUse<"manage_mode"> {
	name: "manage_mode"
	params: Partial<
		Pick<
			Record<ToolParamName, string>,
			| "action"
			| "slug"
			| "name"
			| "role_definition"
			| "when_to_use"
			| "description"
			| "custom_instructions"
			| "groups"
			| "icon_name"
			| "copy_from"
			| "switch_after"
			| "reason"
		>
	>
}
// kilocode_change end

export interface NewTaskToolUse extends ToolUse<"new_task"> {
	name: "new_task"
	params: Partial<Pick<Record<ToolParamName, string>, "mode" | "message" | "todos">>
}

export interface RunSlashCommandToolUse extends ToolUse<"run_slash_command"> {
	name: "run_slash_command"
	params: Partial<Pick<Record<ToolParamName, string>, "command" | "args">>
}

// kilocode_change start: Morph fast apply

export interface FastEditFileToolUse extends ToolUse {
	name: "fast_edit_file"
	params: Required<Pick<Record<ToolParamName, string>, "target_file" | "instructions" | "code_edit">>
}
// kilocode_change end

export interface GenerateImageToolUse extends ToolUse<"generate_image"> {
	name: "generate_image"
	params: Partial<Pick<Record<ToolParamName, string>, "prompt" | "path" | "image">>
}

// Define tool group configuration
export type ToolGroupConfig = {
	tools: readonly string[]
	alwaysAvailable?: boolean // Whether this group is always available and shouldn't show in prompts view
	customTools?: readonly string[] // Opt-in only tools - only available when explicitly included via model's includedTools
}

export const TOOL_DISPLAY_NAMES: Record<ToolName, string> = {
	execute_command: "run commands",
	read_file: "read files",
	fetch_instructions: "fetch instructions",
	write_to_file: "write files",
	apply_diff: "apply changes",
	// kilocode_change start
	// edit_file: "edit file",
	delete_file: "delete files",
	report_bug: "report bug",
	condense: "condense the current context window",
	// kilocode_change start
	search_and_replace: "apply changes using search and replace",
	search_replace: "apply single search and replace",
	edit_file: "edit files using search and replace",
	// kilocode_change start: Fast Apply
	fast_edit_file: "edit files using Fast Apply",
	// kilocode_change end
	apply_patch: "apply patches using codex format",
	search_files: "search files",
	list_files: "list files",
	browser_action: "use a browser",
	use_mcp_tool: "use mcp tools",
	access_mcp_resource: "access mcp resources",
	ask_followup_question: "ask questions",
	attempt_completion: "complete tasks",
	switch_mode: "switch modes",
	switch_provider_profile: "switch provider profiles",
	// kilocode_change start: agent-managed provider profiles
	manage_provider_profile: "manage provider profiles",
	// kilocode_change end
	// kilocode_change start: agent-managed modes
	manage_mode: "manage modes",
	// kilocode_change end
	new_task: "create new task",
	// kilocode_change start: parallel subagents & workspaces
	dispatch_subagents: "dispatch parallel subagents",
	workspace_status: "check parallel workspaces",
	workspace_create: "create parallel workspace",
	workspace_merge: "merge parallel workspace",
	// kilocode_change end
	new_rule: "create new rule",
	codebase_search: "codebase search",
	bind_task_progress: "bind task progress",
	update_todo_list: "update todo list",
	run_slash_command: "run slash command",
	generate_image: "generate images",
	custom_tool: "use custom tools",
} as const

// Define available tool groups.
export const TOOL_GROUPS: Record<ToolGroup, ToolGroupConfig> = {
	read: {
		tools: ["read_file", "fetch_instructions", "search_files", "list_files", "codebase_search"],
	},
	edit: {
		tools: [
			"apply_diff",
			"edit_file",
			// kilocode_change start: Fast Apply
			"fast_edit_file",
			// kilocode_change end
			"write_to_file",
			"delete_file", // kilocode_change
			"new_rule", // kilocode_change
			"generate_image",
		],
		customTools: ["search_and_replace", "search_replace", "edit_file", "apply_patch"],
	},
	browser: {
		tools: ["browser_action"],
	},
	command: {
		tools: ["execute_command"],
	},
	mcp: {
		tools: ["use_mcp_tool", "access_mcp_resource"],
	},
	modes: {
		tools: [
			"switch_mode",
			"switch_provider_profile",
			// kilocode_change start: agent-managed provider profiles
			"manage_provider_profile",
			// kilocode_change end
			// kilocode_change start: agent-managed modes
			"manage_mode",
			// kilocode_change end
			// kilocode_change: new_task removed in 9.2.4 — merged into dispatch_subagents
			// kilocode_change start: parallel subagents & workspaces
			"dispatch_subagents",
			"workspace_status",
			"workspace_create",
			"workspace_merge",
			// kilocode_change end
		],
		alwaysAvailable: true,
	},
}

// Tools that are always available to all modes.
export const ALWAYS_AVAILABLE_TOOLS: ToolName[] = [
	"ask_followup_question",
	"attempt_completion",
	"switch_mode",
	"switch_provider_profile",
	// kilocode_change start: agent-managed provider profiles
	"manage_provider_profile",
	// kilocode_change end
	// kilocode_change start: agent-managed modes
	"manage_mode",
	// kilocode_change end
	// kilocode_change: new_task removed in 9.2.4 — merged into dispatch_subagents
	"report_bug",
	"condense", // kilocode_Change
	"bind_task_progress",
	"run_slash_command",
	// kilocode_change start: parallel subagents & workspaces
	"dispatch_subagents",
	"workspace_status",
	"workspace_create",
	"workspace_merge",
	// kilocode_change end
] as const

/**
 * Central registry of tool aliases.
 * Maps alias name -> canonical tool name.
 *
 * This allows models to use alternative names for tools (e.g., "edit_file" instead of "apply_diff").
 * When a model calls a tool by its alias, the system resolves it to the canonical name for execution,
 * but preserves the alias in API conversation history for consistency.
 *
 * To add a new alias, simply add an entry here. No other files need to be modified.
 */
export const TOOL_ALIASES: Record<string, ToolName> = {
	write_file: "write_to_file",
	update_todo_list: "bind_task_progress",
} as const

export type DiffResult =
	| { success: true; content: string; failParts?: DiffResult[] }
	| ({
			success: false
			error?: string
			details?: {
				similarity?: number
				threshold?: number
				matchedRange?: { start: number; end: number }
				searchContent?: string
				bestMatch?: string
			}
			failParts?: DiffResult[]
	  } & ({ error: string } | { failParts: DiffResult[] }))

export interface DiffItem {
	content: string
	startLine?: number
}

export interface DiffStrategy {
	/**
	 * Get the name of this diff strategy for analytics and debugging
	 * @returns The name of the diff strategy
	 */
	getName(): string

	/**
	 * Get the tool description for this diff strategy
	 * @param args The tool arguments including cwd and toolOptions
	 * @returns The complete tool description including format requirements and examples
	 */
	getToolDescription(args: { cwd: string; toolOptions?: { [key: string]: string } }): string

	/**
	 * Apply a diff to the original content
	 * @param originalContent The original file content
	 * @param diffContent The diff content in the strategy's format (string for legacy, DiffItem[] for new)
	 * @param startLine Optional line number where the search block starts. If not provided, searches the entire file.
	 * @param endLine Optional line number where the search block ends. If not provided, searches the entire file.
	 * @returns A DiffResult object containing either the successful result or error details
	 */
	applyDiff(
		originalContent: string,
		diffContent: string | DiffItem[],
		startLine?: number,
		endLine?: number,
	): Promise<DiffResult>

	getProgressStatus?(toolUse: ToolUse, result?: any): ToolProgressStatus
}
