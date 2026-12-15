import fs from "fs/promises"
import path from "path"

import { hasAnyToggles, loadEnabledRules } from "./kilo"

// kilocode_change start
let vscodeAPI: typeof import("vscode") | undefined
try {
	vscodeAPI = require("vscode")
} catch (e) {
	// In environments where 'vscode' is not available (like webview-ui build),
	// vscodeAPI will remain undefined. Notifications will not be shown.
	// This is acceptable as notifications are a progressive enhancement.
}

let hasShownNonKilocodeRulesMessage = false
// kilocode_change end

import { Dirent } from "fs"

import { isLanguage } from "@roo-code/types"

import type { SystemPromptSettings } from "../types"
import { getEffectiveProtocol, isNativeProtocol } from "@roo-code/types"

import { LANGUAGES } from "../../../shared/language"
import { ClineRulesToggles } from "../../../shared/cline-rules" // kilocode_change
import {
	getRooDirectoriesForCwd,
	getAllRooDirectoriesForCwd,
	getAgentsDirectoriesForCwd,
	getGlobalRooDirectory,
} from "../../../services/roo-config"

/**
 * Safely read a file and return its trimmed content
 */
async function safeReadFile(filePath: string): Promise<string> {
	try {
		const content = (await fs.readFile(filePath, "utf-8")) ?? ""
		return content.trim()
	} catch (err) {
		const errorCode = (err as NodeJS.ErrnoException).code
		if (!errorCode || !["ENOENT", "EISDIR"].includes(errorCode)) {
			throw err
		}
		return ""
	}
}

/**
 * Check if a directory exists
 */
async function directoryExists(dirPath: string): Promise<boolean> {
	try {
		const stats = await fs.stat(dirPath)
		return stats.isDirectory()
	} catch (err) {
		return false
	}
}

const MAX_DEPTH = 5

/**
 * Recursively resolve directory entries and collect file paths
 */
async function resolveDirectoryEntry(
	entry: Dirent,
	dirPath: string,
	fileInfo: Array<{ originalPath: string; resolvedPath: string }>,
	depth: number,
): Promise<void> {
	// Avoid cyclic symlinks
	if (depth > MAX_DEPTH) {
		return
	}

	const fullPath = path.resolve(entry.parentPath || dirPath, entry.name)
	if (entry.isFile()) {
		// Regular file - both original and resolved paths are the same
		fileInfo.push({ originalPath: fullPath, resolvedPath: fullPath })
	} else if (entry.isSymbolicLink()) {
		// Await the resolution of the symbolic link
		await resolveSymLink(fullPath, fileInfo, depth + 1)
	}
}

/**
 * Recursively resolve a symbolic link and collect file paths
 */
async function resolveSymLink(
	symlinkPath: string,
	fileInfo: Array<{ originalPath: string; resolvedPath: string }>,
	depth: number,
): Promise<void> {
	// Avoid cyclic symlinks
	if (depth > MAX_DEPTH) {
		return
	}
	try {
		// Get the symlink target
		const linkTarget = await fs.readlink(symlinkPath)
		// Resolve the target path (relative to the symlink location)
		const resolvedTarget = path.resolve(path.dirname(symlinkPath), linkTarget)

		// Check if the target is a file
		const stats = await fs.stat(resolvedTarget)
		if (stats.isFile()) {
			// For symlinks to files, store the symlink path as original and target as resolved
			fileInfo.push({
				originalPath: symlinkPath,
				resolvedPath: resolvedTarget,
			})
		} else if (stats.isDirectory()) {
			const anotherEntries = await fs.readdir(resolvedTarget, {
				withFileTypes: true,
				recursive: true,
			})
			// Collect promises for recursive calls within the directory
			const directoryPromises: Promise<void>[] = []
			for (const anotherEntry of anotherEntries) {
				directoryPromises.push(resolveDirectoryEntry(anotherEntry, resolvedTarget, fileInfo, depth + 1))
			}
			// Wait for all entries in the resolved directory to be processed
			await Promise.all(directoryPromises)
		} else if (stats.isSymbolicLink()) {
			// Handle nested symlinks by awaiting the recursive call
			await resolveSymLink(resolvedTarget, fileInfo, depth + 1)
		}
	} catch (err) {
		// Skip invalid symlinks
	}
}

/**
 * Read all text files from a directory in alphabetical order
 */
async function readTextFilesFromDirectory(dirPath: string): Promise<Array<{ filename: string; content: string }>> {
	try {
		const entries = await fs.readdir(dirPath, {
			withFileTypes: true,
			recursive: true,
		})

		// Process all entries - regular files and symlinks that might point to files
		// Store both original path (for sorting) and resolved path (for reading)
		const fileInfo: Array<{ originalPath: string; resolvedPath: string }> = []
		// Collect promises for the initial resolution calls
		const initialPromises: Promise<void>[] = []

		for (const entry of entries) {
			initialPromises.push(resolveDirectoryEntry(entry, dirPath, fileInfo, 0))
		}

		// Wait for all asynchronous operations (including recursive ones) to complete
		await Promise.all(initialPromises)

		// kilocode_change, must be imported at submodule level because the module is imported in the webview-ui
		const { isBinaryFile } = await import("isbinaryfile")

		const fileContents = await Promise.all(
			fileInfo.map(async ({ originalPath, resolvedPath }) => {
				try {
					// Check if it's a file (not a directory)
					const stats = await fs.stat(resolvedPath)
					if (stats.isFile()) {
						// Filter out cache files and system files that shouldn't be in rules
						if (!shouldIncludeRuleFile(resolvedPath)) {
							return null
						}

						// kilocode_change start
						if (stats.size > 0 && (await isBinaryFile(resolvedPath))) {
							return null
						}
						// kilocode_change end

						const content = await safeReadFile(resolvedPath)
						// Use resolvedPath for display to maintain existing behavior
						return { filename: resolvedPath, content, sortKey: originalPath }
					}
					return null
				} catch (err) {
					return null
				}
			}),
		)

		// Filter out null values (directories, failed reads, or excluded files)
		const filteredFiles = fileContents.filter(
			(item): item is { filename: string; content: string; sortKey: string } => item !== null,
		)

		// Sort files alphabetically by the original filename (case-insensitive) to ensure consistent order
		// For symlinks, this will use the symlink name, not the target name
		return filteredFiles
			.sort((a, b) => {
				const filenameA = path.basename(a.sortKey).toLowerCase()
				const filenameB = path.basename(b.sortKey).toLowerCase()
				return filenameA.localeCompare(filenameB)
			})
			.map(({ filename, content }) => ({ filename, content }))
	} catch (err) {
		return []
	}
}

/**
 * Format content from multiple files with filenames as headers
 * @param files - Array of files with filename (absolute path) and content
 * @param cwd - Current working directory for computing relative paths
 */
function formatDirectoryContent(files: Array<{ filename: string; content: string }>, cwd: string): string {
	if (files.length === 0) return ""

	return files
		.map((file) => {
			// Compute relative path for display
			const displayPath = path.relative(cwd, file.filename)
			return `# Rules from ${displayPath}:\n${file.content}`
		})
		.join("\n\n")
}

/**
 * Load rule files from global, project-local, and optionally subfolder directories
 * Rules are loaded in order: global first, then project-local, then subfolders (alphabetically)
 *
 * @param cwd - Current working directory (project root)
 * @param enableSubfolderRules - Whether to include rules from subdirectories (default: false)
 */
export async function loadRuleFiles(cwd: string, enableSubfolderRules: boolean = false): Promise<string> {
	const rules: string[] = []
	// Use recursive discovery only if enableSubfolderRules is true
	const rooDirectories = enableSubfolderRules ? await getAllRooDirectoriesForCwd(cwd) : getRooDirectoriesForCwd(cwd)

	// Check for .roo/rules/ directories in order (global, project-local, and optionally subfolders)
	for (const rooDir of rooDirectories) {
		const rulesDir = path.join(rooDir, "rules")
		if (await directoryExists(rulesDir)) {
			const files = await readTextFilesFromDirectory(rulesDir)
			if (files.length > 0) {
				const content = formatDirectoryContent(files, cwd)
				rules.push(content)
			}
		}
	}

	// If we found rules in .roo/rules/ directories, return them
	if (rules.length > 0) {
		return "\n# Rules from .roo directories:\n\n" + rules.join("\n\n")
	}

	// Fall back to existing behavior for legacy .roorules/.clinerules files
	const ruleFiles = [".kilocoderules", ".roorules", ".clinerules"]

	for (const file of ruleFiles) {
		const content = await safeReadFile(path.join(cwd, file))
		if (content) {
			if (file !== ".kilocoderules" && vscodeAPI && !hasShownNonKilocodeRulesMessage) {
				// kilocode_change: show message to move to .kilocode/rules/
				vscodeAPI.window.showWarningMessage(
					`Loading non-Kilocode rules from ${file}, consider moving to .kilocode/rules/`,
				)
				hasShownNonKilocodeRulesMessage = true
			} // kilocode_change end
			return `\n# Rules from ${file}:\n${content}\n`
		}
	}

	return ""
}

/**
 * Load AGENTS.md or AGENT.md file from a specific directory
 * Checks for both AGENTS.md (standard) and AGENT.md (alternative) for compatibility
 *
 * @param directory - Directory to check for AGENTS.md
 * @param showPath - Whether to include the directory path in the header
 * @param cwd - Current working directory for computing relative paths (optional)
 */
async function loadAgentRulesFileFromDirectory(
	directory: string,
	showPath: boolean = false,
	cwd?: string,
): Promise<string> {
	// Try both filenames - AGENTS.md (standard) first, then AGENT.md (alternative)
	const filenames = ["AGENTS.md", "AGENT.md"]

	for (const filename of filenames) {
		try {
			const agentPath = path.join(directory, filename)
			let resolvedPath = agentPath

			// Check if file exists and handle symlinks
			try {
				const stats = await fs.lstat(agentPath)
				if (stats.isSymbolicLink()) {
					// Create a temporary fileInfo array to use with resolveSymLink
					const fileInfo: Array<{
						originalPath: string
						resolvedPath: string
					}> = []

					// Use the existing resolveSymLink function to handle symlink resolution
					await resolveSymLink(agentPath, fileInfo, 0)

					// Extract the resolved path from fileInfo
					// kilocode_change start - add null check for fileInfo[0]
					if (fileInfo.length > 0 && fileInfo[0]) {
						// kilocode_change end
						resolvedPath = fileInfo[0].resolvedPath
					}
				}
			} catch (err) {
				// If lstat fails (file doesn't exist), try next filename
				continue
			}

			// Read the content from the resolved path
			const content = await safeReadFile(resolvedPath)
			if (content) {
				// Compute relative path for display if cwd is provided
				const displayPath = cwd ? path.relative(cwd, directory) : directory
				const header = showPath
					? `# Agent Rules Standard (${filename}) from ${displayPath}:`
					: `# Agent Rules Standard (${filename}):`
				return `${header}\n${content}`
			}
		} catch (err) {
			// Silently ignore errors - agent rules files are optional
		}
	}
	return ""
}

/**
 * Load AGENTS.md or AGENT.md file from the project root if it exists
 * Checks for both AGENTS.md (standard) and AGENT.md (alternative) for compatibility
 *
 * @deprecated Use loadAllAgentRulesFiles for loading from all directories
 */
async function loadAgentRulesFile(cwd: string): Promise<string> {
	return loadAgentRulesFileFromDirectory(cwd, false, cwd)
}

/**
 * Load all AGENTS.md files from project root and optionally subdirectories with .roo folders
 * Returns combined content with clear path headers for each file
 *
 * @param cwd - Current working directory (project root)
 * @param enableSubfolderRules - Whether to include AGENTS.md from subdirectories (default: false)
 * @returns Combined AGENTS.md content from all locations
 */
async function loadAllAgentRulesFiles(cwd: string, enableSubfolderRules: boolean = false): Promise<string> {
	const agentRules: string[] = []

	// When subfolder rules are disabled, only load from root
	if (!enableSubfolderRules) {
		const content = await loadAgentRulesFileFromDirectory(cwd, false, cwd)
		if (content && content.trim()) {
			agentRules.push(content.trim())
		}
		return agentRules.join("\n\n")
	}

	// When enabled, load from root and all subdirectories with .roo folders
	const directories = await getAgentsDirectoriesForCwd(cwd)

	for (const directory of directories) {
		// Show path for all directories except the root
		const showPath = directory !== cwd
		const content = await loadAgentRulesFileFromDirectory(directory, showPath, cwd)
		if (content && content.trim()) {
			agentRules.push(content.trim())
		}
	}

	return agentRules.join("\n\n")
}

export async function addCustomInstructions(
	modeCustomInstructions: string,
	globalCustomInstructions: string,
	cwd: string,
	mode: string,
	// kilocode_change begin: rule toggles
	options: {
		language?: string
		rooIgnoreInstructions?: string
		localRulesToggleState?: ClineRulesToggles
		globalRulesToggleState?: ClineRulesToggles
		settings?: SystemPromptSettings
		taskId?: string
		/** Internal: the caller appends the full host block; user rules remain untouched. */
		omitTaskProgressFileInstructions?: boolean // kilocode_change
	} = {},
	// kilocode_change end
): Promise<string> {
	const sections = []

	// Get the enableSubfolderRules setting (default: false)
	const enableSubfolderRules = options.settings?.enableSubfolderRules ?? false

	// Load mode-specific rules if mode is provided
	let modeRuleContent = ""
	let usedRuleFile = ""

	if (mode) {
		const modeRules: string[] = []
		// Use recursive discovery only if enableSubfolderRules is true
		const rooDirectories = enableSubfolderRules
			? await getAllRooDirectoriesForCwd(cwd)
			: getRooDirectoriesForCwd(cwd)

		// Check for .roo/rules-${mode}/ directories in order (global, project-local, and optionally subfolders)
		for (const rooDir of rooDirectories) {
			const modeRulesDir = path.join(rooDir, `rules-${mode}`)
			if (await directoryExists(modeRulesDir)) {
				const files = await readTextFilesFromDirectory(modeRulesDir)
				if (files.length > 0) {
					const content = formatDirectoryContent(files, cwd)
					modeRules.push(content)
				}
			}
		}

		// If we found mode-specific rules in .roo/rules-${mode}/ directories, use them
		if (modeRules.length > 0) {
			modeRuleContent = "\n" + modeRules.join("\n\n")
			usedRuleFile = `rules-${mode} directories`
		} else {
			// Fall back to existing behavior for legacy files
			const rooModeRuleFile = `.kilocoderules-${mode}`
			modeRuleContent = await safeReadFile(path.join(cwd, rooModeRuleFile))
			if (modeRuleContent) {
				usedRuleFile = rooModeRuleFile
			}
		}
	}

	// Add language preference if provided
	if (options.language) {
		const languageName = isLanguage(options.language) ? LANGUAGES[options.language] : options.language
		sections.push(
			`Language Preference:\nYou should always speak and think in the "${languageName}" (${options.language}) language unless the user gives you instructions below to do otherwise.`,
		)
	}

	// Add global instructions first
	if (typeof globalCustomInstructions === "string" && globalCustomInstructions.trim()) {
		sections.push(`Global Instructions:\n${globalCustomInstructions.trim()}`)
	}

	// Add mode-specific instructions after
	if (typeof modeCustomInstructions === "string" && modeCustomInstructions.trim()) {
		sections.push(`Mode-specific Instructions:\n${modeCustomInstructions.trim()}`)
	}

	// kilocode_change start
	const taskProgressFileEnabled = options.settings?.taskProgressFileEnabled !== false
	if (taskProgressFileEnabled && !options.omitTaskProgressFileInstructions) {
		sections.push(`Task Progress File:
Canonical file format (mandatory; this is not YAML frontmatter): the first non-empty line must be exactly \`<!-- deeptask-task-id:<instance-id> -->\`, for example \`<!-- deeptask-task-id:example-instance-id -->\`. The example value is illustrative only and must never be copied into a real task file. Do not put \`deeptask-task-id\` inside \`---\` YAML delimiters, a heading, or a code fence. After the marker, write an optional title and exactly one ordinary Markdown checklist. Use \`- [ ]\` for pending, \`- [-]\` for in progress, and \`- [x]\` for completed. The model creates and updates this file; the host validates it and projects it into native state. Never add a \`deeptask-native-todo-list\` section or any second mirrored checklist. A recovered file's marker and path are persistent instance identity: never replace, normalize, or regenerate them from the current host task ID or runtime instance ID. The current host task ID is only a candidate-discovery key; it is never permission to rewrite a recovered marker. When continuing or restoring work, use the existing file and its exact marker. If a native todo request is stale, the host restores the native list from the authoritative file without failing the task; do not rewrite the marker or repeat the same stale request. A genuinely unavailable or ambiguous binding remains an error and must be repaired at the file/binding boundary. A conversation has one active checklist instance: every later executable request in the same conversation must reuse the existing file, path, and marker, then append an agent-authored milestone to that file. Create a new instance ID only when no active checklist exists for the conversation, such as after the prior checklist has been fully completed and archived. Before the native todo update, write the complete file, read it back, and verify its marker, checklist, order, statuses, and hierarchy. The host never creates or silently repairs the first task file at the native TODO boundary. Only after verification succeeds, submit an exact top-to-bottom projection of every checklist item: the native projection must preserve the file's item order, text, status, and indentation-derived depth; do not omit, reorder, summarize, or invent items in that projection. That projection constraint is not a ban on adding milestones to the Markdown file: new work still goes into the file first (or into a split light file if the write would grow past the cap). Any file or TODO synchronization failure is a model-visible error: record it in the authoritative file and repair the file/binding boundary before retrying.
Before completing any non-trivial task, create a concise task-specific Markdown progress checklist file under the current workspace's EXTRA/task/ directory, creating the directory when needed. First look in EXTRA/task/ for an existing matching file and use it to restore cross-session progress. The HTML marker deeptask-task-id identifies one task-checklist instance, not the whole conversation. The first checklist may use the host task ID. Every later executable request in the same conversation, including a distinct objective, feedback, correction, continuation, title change, context restoration, or edited resend, must reuse the focused active file and its exact marker and append new agent-authored milestones to its existing checklist. Never create a second active checklist file while the conversation already has one; never rewrite its marker from a later host or runtime task ID. After the prior checklist is fully completed and archived, a later executable request in the same conversation creates a new file that still uses the current host task ID as its marker; do not invent a new instance ID for that next file. An archived file records only its own completed task; it never permits ignoring a later request. Create a new task-specific file only after confirming that the conversation has no active checklist because the prior instance was fully completed and archived. Name new files from a concise, filesystem-safe form of the task title (for example, DEEPTASK_RELEASE_VALIDATION_PROGRESS.md), never an opaque generated identifier. Keep one task's evolving checklist in its same Markdown file; when the work requires decomposition, append appropriately indented Markdown checklist children below their parent item, using as many levels as the task scale needs rather than creating separate progress files for substeps. HARD LIMIT: every EXTRA/task Markdown file — the authoritative root pointer AND every light subtask file — MUST stay at most 30 lines and at most 4 nesting levels. This is a host-enforced growth gate, not a freeze gate: writes that create or grow an over-limit file are rejected immediately; shrinks and status-only updates on an already-over-limit file are allowed until it is under the cap. Overflow is never solved by stopping all writes, omitting new milestones, freezing the current 30-line file, or leaving an over-limit file in place. Do not refuse to add work because the file is already at or over the cap; split first, then keep adding. The moment any of those files would exceed either bound, immediately split into a directory structure: create EXTRA/task/<short-title>/ if missing, move overflowing progress into new light files under that directory, and keep adding the required work. Light files have the same 30-line / 4-level cap; if a light file would overflow, split it again into a subdirectory of the task directory. First create a top-level task directory EXTRA/task/<short-title>/, then split light subtask files inside that directory: (1) the conversation still has exactly one authoritative checklist, which MUST remain a direct EXTRA/task/*.md child and is the only file allowed to contain deeptask-task-id; (2) light files under the task directory MUST NOT contain deeptask-task-id; (3) daily progress is written only in the light files; (4) the root pointer file keeps only current cell / falsification line / child paths; (5) when a light file completes, write one-sentence conclusion back to the root pointer, then archive the light file to EXTRA/task/finished/; (6) never create a second authoritative checklist with a task-id for the split. Keep the file updated with completed, in-progress, and pending items. Do not create task progress files in the workspace root. A plain acknowledgement, clarification, status report, or edited resend is not new executable work. However, direct defect reports, negative feedback about behavior, and requests to fix or improve something are executable work even when phrased as a question or short correction; reuse the focused file and add an agent-authored child milestone immediately. If analysis of an ambiguous message confirms a defect that should be fixed, convert that conclusion into a milestone before further explanation or tool work. A new file is allowed only after identifying a distinct actionable objective; first record an agent-authored milestone in that file, then synchronize the native expandable todo list from the same checklist. The file is the sole durable checklist: never append a deeptask-native-todo-list mirror section. The file write must succeed before the native todo update, and the native list must be an exact projection of the file's full hierarchy. If the file write or checklist synchronization fails, stop the current substep and report the failure instead of silently continuing. Context compression, automatic continuation, restoration, ordinary user feedback, and edited resends within an existing task are not new tasks: retain the already-loaded context and do not repeat task-start actions such as querying Obsidian or other long-term memory. Treat it as durable cross-session state, not a running activity log, and track work at the smallest independently verifiable subtask granularity. Before starting a subtask, immediately mark its exact checklist item in_progress; after implementation and verification succeed, immediately mark it completed and synchronize both stores before unrelated work. Never batch several independently verifiable status transitions into one later update merely for convenience. Multiple tool calls within one subtask do not require repeated progress-file writes. Also update promptly when a tool fails, a blocker appears, or a material decision changes the plan. Strictly distinguish THIS host's task files from every other EXTRA/task Markdown: THIS host owns only the unique EXTRA/task/*.md whose deeptask-task-id matches the current host task ID, plus that file's light files under EXTRA/task/<title>/. Sibling conversations, foreign markers, archived copies, and any other Markdown in EXTRA/task/ are not this host's files. In a multi-level checklist the root is unfinished until every item on it AND every still-active light file it points to is done; completing a child or light file does not complete the root; completing a nested item does not complete its parent. Do not call attempt_completion while any of THIS host's own files still has a pending or in-progress item. The root task cannot finish until the whole owned tree is done. Before completion, check every checklist item in THIS host's own task Markdown, then move that fully completed Markdown into EXTRA/task/finished/ to retain an archive without affecting future task acceptance. Sibling conversations' EXTRA/task files must not block this host. Completion is prohibited only while this host's own active checklist still contains a pending or in-progress item; this gate delays only completion of the current work and must never suppress, reject, or ignore later user requests. Inspect and complete every open item in this host's checklist, not only the in-memory todo list. This uses the same workspace artifact layout as EXTRA/bash/ for long-command scripts and durable command output in EXTRA/output/.`)
		if (options.taskId) {
			sections.push(
				`Task progress binding: the host task ID is \`${options.taskId}\`. If no matching active file exists, the first new file MUST begin with exactly \`<!-- deeptask-task-id:${options.taskId} -->\`; do not guess or invent this value.`,
			)
		}
	}
	// kilocode_change end

	// Add rules - include both mode-specific and generic rules if they exist
	const rules = []

	// Add mode-specific rules first if they exist
	if (modeRuleContent && modeRuleContent.trim()) {
		if (usedRuleFile.includes(path.join(".kilocode", `rules-${mode}`))) {
			rules.push(modeRuleContent.trim())
		} else {
			rules.push(`# Rules from ${usedRuleFile}:\n${modeRuleContent}`)
		}
	}

	if (options.rooIgnoreInstructions) {
		rules.push(options.rooIgnoreInstructions)
	}

	// Add AGENTS.md content if enabled (default: true)
	// Load from root and optionally subdirectories with .roo folders based on enableSubfolderRules setting
	if (options.settings?.useAgentRules !== false) {
		const agentRulesContent = await loadAllAgentRulesFiles(cwd, enableSubfolderRules)
		if (agentRulesContent && agentRulesContent.trim()) {
			rules.push(agentRulesContent.trim())
		}
	}

	// kilocode_change start: rule toggles
	if (hasAnyToggles(options.localRulesToggleState) || hasAnyToggles(options.globalRulesToggleState)) {
		const genericRuleContent =
			(
				await loadEnabledRules(
					cwd,
					options.localRulesToggleState || {},
					options.globalRulesToggleState || {},
					directoryExists,
					readTextFilesFromDirectory,
				)
			)?.trim() ?? ""
		if (genericRuleContent) {
			rules.push(genericRuleContent)
		}
	} else {
		// Fallback to legacy function if no toggle states provided
		const genericRuleContent = await loadRuleFiles(cwd, enableSubfolderRules)
		if (genericRuleContent && genericRuleContent.trim()) {
			rules.push(genericRuleContent.trim())
		}
	}
	// kilocode_change end

	if (rules.length > 0) {
		sections.push(`Rules:\n\n${rules.join("\n\n")}`)
	}

	// kilocode_change start
	if (!taskProgressFileEnabled) {
		sections.push(`Task Progress File Disabled:
The task progress file prompt setting is turned off. Do not create, update, or require Markdown progress checklist files for this task, even if other custom instructions or rules mention progress checklist files.`)
	}
	// kilocode_change end

	const joinedSections = sections.join("\n\n")

	const effectiveProtocol = getEffectiveProtocol(options.settings?.toolProtocol)

	return joinedSections
		? `
====

USER'S CUSTOM INSTRUCTIONS

The following additional instructions are provided by the user, and should be followed to the best of your ability${
				isNativeProtocol(effectiveProtocol) ? "." : " without interfering with the TOOL USE guidelines."
			}

${joinedSections}
`
		: ""
}

/**
 * Check if a file should be included in rule compilation.
 * Excludes cache files and system files that shouldn't be processed as rules.
 */
function shouldIncludeRuleFile(filename: string): boolean {
	const basename = path.basename(filename)

	const cachePatterns = [
		"*.DS_Store",
		"*.bak",
		"*.cache",
		"*.crdownload",
		"*.db",
		"*.dmp",
		"*.dump",
		"*.eslintcache",
		"*.lock",
		"*.log",
		"*.old",
		"*.part",
		"*.partial",
		"*.pyc",
		"*.pyo",
		"*.stackdump",
		"*.swo",
		"*.swp",
		"*.temp",
		"*.tmp",
		"Thumbs.db",
	]

	return !cachePatterns.some((pattern) => {
		if (pattern.startsWith("*.")) {
			const extension = pattern.slice(1)
			return basename.endsWith(extension)
		} else {
			return basename === pattern
		}
	})
}
