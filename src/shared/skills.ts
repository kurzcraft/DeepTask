/**
 * Skill metadata for discovery (loaded at startup)
 * Only name and description are required for now
 */
export type SkillSource = "global" | "project" | "bundled"

export interface SkillMetadata {
	name: string // Required: skill identifier
	description: string // Required: when to use this skill
	path: string // Absolute path to SKILL.md
	source: SkillSource // bundled = VSIX defaults/skills; global/project may override
	mode?: string // If set, skill is only available in this mode
}

/**
 * Full skill content (loaded on activation)
 */
export interface SkillContent extends SkillMetadata {
	instructions: string // Full markdown body
}
