import { useMemo } from "react"
import { useExtensionState } from "@src/context/ExtensionStateContext"

/**
 * Custom hook that creates and returns the auto-approval toggles object
 * This encapsulates the logic for creating the toggles object from extension state
 */
export function useAutoApprovalToggles() {
	const {
		alwaysAllowReadOnly,
		alwaysAllowWrite,
		alwaysAllowDelete, // kilocode_change
		alwaysAllowExecute,
		alwaysAllowBrowser,
		alwaysAllowMcp,
		alwaysAllowModeSwitch,
		alwaysAllowProviderProfileSwitch, // kilocode_change
		alwaysAllowFollowupQuestions,
		forceContinueEnabled, // kilocode_change: force-continue completion gate
		agentSubagentDispatchEnabled, // kilocode_change: parallel subagents
		agentWorkspaceManagementEnabled, // kilocode_change: parallel workspaces
	} = useExtensionState()

	// kilocode_change: 9.2.4 removed alwaysAllowSubtasks from the panel toggles
	// (duplicate of the agentSubagentDispatchEnabled capability toggle).
	const toggles = useMemo(
		() => ({
			alwaysAllowReadOnly,
			alwaysAllowWrite,
			alwaysAllowDelete, // kilocode_change
			alwaysAllowExecute,
			alwaysAllowBrowser,
			alwaysAllowMcp,
			alwaysAllowModeSwitch,
			alwaysAllowProviderProfileSwitch, // kilocode_change
			alwaysAllowFollowupQuestions,
			forceContinueEnabled, // kilocode_change: force-continue completion gate
			agentSubagentDispatchEnabled, // kilocode_change: parallel subagents
			agentWorkspaceManagementEnabled, // kilocode_change: parallel workspaces
		}),
		[
			alwaysAllowReadOnly,
			alwaysAllowWrite,
			alwaysAllowDelete, // kilocode_change
			alwaysAllowExecute,
			alwaysAllowBrowser,
			alwaysAllowMcp,
			alwaysAllowModeSwitch,
			alwaysAllowProviderProfileSwitch, // kilocode_change
			alwaysAllowFollowupQuestions,
			forceContinueEnabled, // kilocode_change: force-continue completion gate
			agentSubagentDispatchEnabled, // kilocode_change: parallel subagents
			agentWorkspaceManagementEnabled, // kilocode_change: parallel workspaces
		],
	)

	return toggles
}
