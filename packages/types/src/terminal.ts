import { z } from "zod"

/**
 * CommandExecutionStatus
 */

export const commandExecutionStatusSchema = z.discriminatedUnion("status", [
	z.object({
		executionId: z.string(),
		status: z.literal("started"),
		pid: z.number().optional(),
		command: z.string(),
		// kilocode_change: owning task id so the webview can ignore events from
		// background conversations (cross-conversation button crosstalk).
		taskId: z.string().optional(),
	}),
	z.object({
		executionId: z.string(),
		status: z.literal("output"),
		output: z.string(),
		// kilocode_change: owning task id (see "started" variant).
		taskId: z.string().optional(),
	}),
	z.object({
		executionId: z.string(),
		status: z.literal("exited"),
		exitCode: z.number().optional(),
		// kilocode_change: owning task id (see "started" variant).
		taskId: z.string().optional(),
	}),
	z.object({
		executionId: z.string(),
		status: z.literal("fallback"),
		// kilocode_change: owning task id (see "started" variant).
		taskId: z.string().optional(),
		// kilocode_change: command text so the rail can list subprocess retries
		// that fire before the subsequent "started" event.
		command: z.string().optional(),
	}),
	z.object({
		executionId: z.string(),
		status: z.literal("timeout"),
		// kilocode_change: owning task id (see "started" variant).
		taskId: z.string().optional(),
	}),
	z.object({
		executionId: z.string(),
		status: z.literal("backgrounded"),
		// kilocode_change: user chose proceed-while-running; the shell no longer
		// blocks inference. The folder rail lists only these rows.
		taskId: z.string().optional(),
		command: z.string().optional(),
		// kilocode_change: required JSON purpose for background commands on the rail.
		purpose: z.string().optional(),
	}),
])

export type CommandExecutionStatus = z.infer<typeof commandExecutionStatusSchema>

/** Live command row for the folder-rail process list (all conversations). */
export type ActiveCommandExecution = {
	taskId: string
	executionId: string
	command: string
	pid?: number
	cmdline?: string
	// kilocode_change: JSON purpose shown as the rail description bubble.
	purpose?: string
}
