import type OpenAI from "openai"

const EXECUTE_COMMAND_DESCRIPTION = `Request to execute a CLI command on the system. MANDATORY SCRIPT-FIRST RULE: every command, regardless of length, MUST first be written to a script file under the current workspace's EXTRA/bash/ directory (create the directory when needed) and then executed by running that script with a short one-line command — never send multi-line commands, heredocs, inline python -c / node -e programs, JSON/YAML/SQL payloads, or nested quoting directly to this tool. HARD LIMIT: if command has more than 2 physical lines (real LF/CRLF/CR; trailing newline is not an extra line; escaped \\n is not a newline), this tool immediately returns a tool error with no approval wait, terminal, or execution — write EXTRA/bash/ and retry a one-line script invocation. The script itself MUST stream the full execution process to the integrated terminal AND persist complete stdout and stderr (for example with tee and pipefail on bash) to a log file under the current workspace's EXTRA/output/ directory, then print the log file path and final exit status; afterwards inspect the saved log with read_file. Foreground vs background is not a command-name list. Foreground: the process holds this tool until it exits, so inference waits — purpose null. Background: after this tool returns, a process is still alive and inference continues — that work MUST appear on the left-rail Background Commands list. Write a background start correctly on the first call: (1) purpose is a non-null, non-empty string of one or two sentences in the user's UI language; missing purpose is rejected BEFORE a terminal opens. (2) stdout must contain a line starting with pid=<n> after the parent detaches. (3) Success is ONLY a matching left-rail row (same executionId, status=backgrounded, that pid, non-empty purpose). stdout pid= with no rail row is a tool error — do not treat it as started. Pattern: self_wake.py start (parent prints pid= and exits 0; child keeps running). A process still in the PTY session group is killed when the window closes; the left-rail list restores after reopen only if that pid is still alive. Do not start a daemon as a silent foreground script with purpose null. Tailor commands to the user's environment and explain their purpose. Keep calls short and observable. Prefer relative paths for terminal consistency.

Parameters:
- command: (required) The short one-line command that runs the prepared script. This should be valid for the current operating system. Ensure the command is properly formatted and does not contain any harmful instructions.
- cwd: (optional) The working directory to execute the command in
- purpose: (required non-empty UI-language sentence(s) when the process stays alive after this tool returns and inference continues; omit/null when the process holds this tool until it exits) Missing purpose on that background work is rejected BEFORE a terminal opens. Success is a matching left-rail row, not stdout pid= alone. Do not repeat the command or process name.

Example: Executing a prepared script
{ "command": "bash EXTRA/bash/run_build.sh", "cwd": null, "purpose": null }

Example: Running a daemon that stays on the left-rail list
{ "command": "bash EXTRA/bash/hover_delete_demo.sh", "cwd": null, "purpose": "让左栏显示一条可悬停删除的后台任务行，睡眠约 30 分钟。" }

Example: Using relative paths
{ "command": "bash ./scripts/verify.sh", "cwd": null, "purpose": null }`

const COMMAND_PARAMETER_DESCRIPTION = `Short one-line command that executes a prepared script file; more than 2 physical lines is an immediate tool error (no approval/terminal); all multi-line or complex work must be scripted under EXTRA/bash/ with durable logs under EXTRA/output/ first`

const CWD_PARAMETER_DESCRIPTION = `Optional working directory for the command, relative or absolute`

const PURPOSE_PARAMETER_DESCRIPTION = `Required non-empty UI-language sentence(s) when the process stays alive after this tool returns and inference continues. Null/empty is rejected BEFORE a terminal opens for that background work. Omit/null when the process holds this tool until it exits. Success is a matching left-rail row, not stdout pid= alone. Do not repeat the command or process name.`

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
					type: ["string", "null"],
					description: PURPOSE_PARAMETER_DESCRIPTION,
				},
			},
			required: ["command", "cwd", "purpose"],
			additionalProperties: false,
		},
	},
} satisfies OpenAI.Chat.ChatCompletionTool
