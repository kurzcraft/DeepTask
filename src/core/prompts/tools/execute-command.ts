import { ToolArgs } from "./types"

export function getExecuteCommandDescription(args: ToolArgs): string | undefined {
	return `## execute_command
Description: Request to execute a short CLI command on the system. Use this when you need to perform system operations or run specific commands to accomplish a task step. You must tailor the command to the user's system and explain what it does. Keep execute_command calls short and observable. MANDATORY SCRIPT-FIRST RULE: every command, long or short, must first be written to a script file under the current workspace's \`EXTRA/bash/\` directory (create the directory when needed) and then executed here with a short one-line command that runs only that script. Multi-line commands, heredocs, inline python -c / node -e programs, JSON/YAML/SQL payloads, nested quoting layers, and embedded document text must NEVER be sent directly to this tool. HARD LIMIT: if \`command\` has more than 2 physical lines (real LF/CRLF/CR; trailing newline is not an extra line; escaped \\\\n is not a newline), this tool immediately returns a tool error with no approval wait, terminal, or execution — write EXTRA/bash/ and retry a one-line script invocation. The script must stream the execution process live to the integrated terminal and persist complete stdout/stderr under the current workspace's \`EXTRA/output/\` directory (for example with tee and pipefail on bash), printing the log file path and final exit status. After it returns, inspect the durable log with read_file. Foreground vs background is not a command-name list. Foreground: the process holds this tool until it exits, so inference waits. Background: after this tool returns, a process is still alive and inference continues — that work MUST appear on the left-rail Background Commands list. ALWAYS emit a <purpose> tag on every call. Never omit it. Never write purpose only in assistant prose — prose does not count. purpose is 1-2 sentences in the user's UI language: foreground = what the script does while this tool waits; background = why the left-rail row exists. Write a background start correctly on the first call: (1) purpose is a non-empty UI-language string; missing/empty is rejected BEFORE a terminal opens. (2) stdout must contain a line starting with pid=<n> after the parent detaches. (3) Success is ONLY a matching left-rail row (same executionId, status=backgrounded, that pid, non-empty purpose). stdout pid= with no rail row is a tool error — do not treat it as started. Pattern: self_wake.py start (parent prints pid= and exits 0; child keeps running). Prefer relative paths that avoid location sensitivity, e.g. \`bash ./EXTRA/bash/run_check.sh\` or \`bash ./scripts/verify.sh\`. If directed by the user, use the \`cwd\` parameter for another directory.
Parameters:
- command: (required) The CLI command to execute. At most 2 physical lines; longer values are an immediate tool error. This should be valid for the current operating system. Ensure the command is properly formatted and does not contain any harmful instructions.
- cwd: (optional) The working directory to execute the command in (default: ${args.cwd})
- purpose: (required) Always present. Never omit. 1-2 UI-language sentences. Background starts that print pid= are rejected BEFORE a terminal opens if this is missing/empty. Do not repeat the command or process name.
Usage:
<execute_command>
<command>Your command here</command>
<cwd>Working directory path (optional)</cwd>
<purpose>1-2 UI-language sentences; always required</purpose>
</execute_command>

Example: Requesting to execute a prepared script
<execute_command>
<command>bash EXTRA/bash/run_build.sh</command>
<purpose>前台跑完构建脚本并写入 EXTRA/output 日志。</purpose>
</execute_command>

Example: Starting a detached daemon that must appear on the left rail
<execute_command>
<command>bash EXTRA/bash/start_text_editor_wake.sh</command>
<purpose>等外部文本编辑器窗口出现后再向本对话发送激活句。</purpose>
</execute_command>

Example: Starting a daemon that stays on the left-rail list
<execute_command>
<command>bash EXTRA/bash/hover_delete_demo.sh</command>
<purpose>让左栏显示一条可悬停删除的后台任务行，睡眠约 30 分钟。</purpose>
</execute_command>

Example: Requesting to execute a prepared script in a specific directory if directed
<execute_command>
<command>bash EXTRA/bash/check_status.sh</command>
<cwd>/home/user/projects</cwd>
<purpose>前台跑完状态检查脚本。</purpose>
</execute_command>`
}
