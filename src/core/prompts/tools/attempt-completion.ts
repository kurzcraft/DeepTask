import { ToolArgs } from "./types"

export function getAttemptCompletionDescription(args?: ToolArgs): string {
	return `## attempt_completion
Description: After each tool use, the user will respond with the result of that tool use, i.e. if it succeeded or failed, along with any reasons for failure. Once you've received the results of tool uses and can confirm that the task is complete, use this tool to present the result of your work to the user. The user may respond with feedback if they are not satisfied with the result, which you can use to make improvements and try again.
IMPORTANT NOTE: This tool CANNOT be used until you've confirmed from the user that any previous tool uses were successful. Failure to do so will result in code corruption and system failure. Before using this tool, you must confirm that you've received successful results from the user for any previous tool uses. If not, then DO NOT use this tool.
ROOT TASK GATE: Strictly distinguish THIS host's task files from every other EXTRA/task Markdown. THIS host owns only the unique EXTRA/task/*.md whose deeptask-task-id matches the current host task ID, plus that file's light files. Sibling conversations' files are not yours. In a multi-level checklist the root is unfinished until every item on it AND every still-active light file it points to is done. Completing a child or light file does not complete the root. Do not call this tool while any of THIS host's own files still has a pending or in-progress item.
Do not lower the bar, relax remaining items mid-task, or close the task because a stage looks done. Partial progress, a child/light-file finish, or a convenient summary is not completion.
Parameters:
- result: (required) The result of the task. Formulate this result in a way that is final and does not require further input from the user. Don't end your result with questions or offers for further assistance.
Usage:
<attempt_completion>
<result>
Your final result description here
</result>
</attempt_completion>

Example: Requesting to attempt completion with a result
<attempt_completion>
<result>
I've updated the CSS
</result>
</attempt_completion>`
}
