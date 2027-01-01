import type OpenAI from "openai"

const EXECUTE_COMMAND_DESCRIPTION = `Request to execute a CLI command on the system. MANDATORY SCRIPT-FIRST RULE: every command, regardless of length, MUST first be written to a script file under the current workspace's EXTRA/bash/ directory (create the directory when needed) and then executed by running that script with a short one-line command — never send multi-line commands, heredocs, inline python -c / node -e programs, JSON/YAML/SQL payloads, or nested quoting directly to this tool. HARD LIMIT: if command has more than 2 physical lines (real LF/CRLF/CR; trailing newline is not an extra line; escaped \\n is not a newline), this tool immediately returns a tool error with no approval wait, terminal, or execution — write EXTRA/bash/ and retry a one-line script invocation. The script itself MUST stream the full execution process to the integrated terminal AND persist complete stdout and stderr (for example with tee and pipefail on bash) to a log file under the current workspace's EXTRA/output/ directory, then print the log file path and final exit status; afterwards inspect the saved log with read_file. Foreground vs background is not a command-name list. Foreground: the process holds this tool until it exits, so inference waits. Background: after this tool returns, a process is still alive and inference continues — that work MUST appear on the left-rail Background Commands list. ALWAYS emit purpose as a JSON string on every call. Never omit the key. Never send JSON null. Never write purpose only in assistant prose — prose does not count. purpose is 1-2 sentences in the user's UI language: foreground = what the script does while this tool waits; background = why the left-rail row exists. Write a background start correctly on the first call: (1) purpose is a non-empty UI-language string in the JSON; missing/null/empty is rejected BEFORE a terminal opens. (2) stdout must contain a line starting with pid=<n> after the parent detaches. (3) Success is ONLY a matching left-rail row (same executionId, status=backgrounded, that pid, non-empty purpose). stdout pid= with no rail row is a tool error — do not treat it as started. Pattern: self_wake.py start (parent prints pid= and exits 0; child keeps running). A process still in the PTY session group is killed when the window closes; the left-rail list restores after reopen only if that pid is still alive. Do not start a daemon as a silent foreground script. Tailor commands to the user's environment. Keep calls short and observable. Prefer relative paths for terminal consistency.

Parameters:
- command: (required) The short one-line command that runs the prepared script. This should be valid for the current operating system. Ensure the command is properly formatted and does not contain any harmful instructions.
- cwd: (optional) The working directory to execute the command in
- purpose: (required JSON string) Always present. Never omit. Never null. 1-2 UI-language sentences. Background starts that print pid= are rejected BEFORE a terminal opens if this is missing/null/empty. Do not repeat the command or process name.

Example: Running a daemon that stays on the left-rail list
{ "command": "bash EXTRA/bash/hover_delete_demo.sh", "cwd": null, "purpose": "让左栏显示一条可悬停删除的后台任务行，睡眠约 30 分钟。" }

Example: Executing a prepared script
{ "command": "bash EXTRA/bash/run_build.sh", "cwd": null, "purpose": "前台跑完构建脚本并写入 EXTRA/output 日志。" }

Example: Using relative paths
{ "command": "bash ./scripts/verify.sh", "cwd": null, "purpose": "前台跑完校验脚本。" }`

const COMMAND_PARAMETER_DESCRIPTION = `Short one-line command that executes a prepared script file; more than 2 physical lines is an immediate tool error (no approval/terminal); all multi-line or complex work must be scripted under EXTRA/bash/ with durable logs under EXTRA/output/ first`

const CWD_PARAMETER_DESCRIPTION = `Optional working directory for the command, relative or absolute`

const PURPOSE_PARAMETER_DESCRIPTION = `Required JSON string on every call. Never omit this key. Never send JSON null. Never write it only in assistant prose — prose does not count. 1-2 sentences in the user's UI language. Foreground: what the script does while this tool waits. Background: why the left-rail row exists. Background starts that print pid= are rejected BEFORE a terminal opens if this is missing, null, or empty. Do not repeat the command or process name.`

export default {
	type: "function",
	function: {
		name: "execute_command",
		description: EXECUTE_COMMAND_DESCRIPTION,
		strict: true,
		parameters: {
			type: "object",
			properties: {
				command: {
					type: "string",
					description: COMMAND_PARAMETER_DESCRIPTION,
				},
				cwd: {
					type: ["string", "null"],
					description: CWD_PARAMETER_DESCRIPTION,
				},
				purpose: {
					type: "string",
					minLength: 1,
					description: PURPOSE_PARAMETER_DESCRIPTION,
				},
			},
			required: ["command", "cwd", "purpose"],
			additionalProperties: false,
		},
	},
} satisfies OpenAI.Chat.ChatCompletionTool
