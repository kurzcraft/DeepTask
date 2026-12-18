import * as fs from "fs/promises"
import * as path from "path"
import * as vscode from "vscode"

import { getGlobalRooDirectory } from "../roo-config"

/**
 * Resolve bundled skills shipped in the VSIX.
 * Packaged builds use dist/defaults/skills; unpacked/dev uses defaults/skills.
 */
export async function resolveBuiltinSkillsDir(context: vscode.ExtensionContext): Promise<string | undefined> {
	const extRoot = context.extensionUri.fsPath
	const candidates = [path.join(extRoot, "dist", "defaults", "skills"), path.join(extRoot, "defaults", "skills")]
	for (const candidate of candidates) {
		if (await exists(candidate)) {
			return candidate
		}
	}
	return undefined
}

/**
 * Seed bundled skills from the VSIX into ~/.deeptask/skills on first run.
 * Never overwrite a skill directory the user already has.
 */
export async function seedBuiltinSkills(context: vscode.ExtensionContext): Promise<void> {
	try {
		const globalSkillsDir = path.join(getGlobalRooDirectory(), "skills")
		await fs.mkdir(globalSkillsDir, { recursive: true })

		const builtinDir = await resolveBuiltinSkillsDir(context)
		if (!builtinDir) {
			return
		}

		const entries = await fs.readdir(builtinDir, { withFileTypes: true }).catch(() => [])
		for (const entry of entries) {
			if (!entry.isDirectory()) {
				continue
			}
			const source = path.join(builtinDir, entry.name)
			const target = path.join(globalSkillsDir, entry.name)
			if (await exists(target)) {
				continue
			}
			await copyDir(source, target)
		}
	} catch {
		// Seeding is best-effort and must never break skill discovery.
	}
}

async function exists(target: string): Promise<boolean> {
	return fs
		.stat(target)
		.then(() => true)
		.catch(() => false)
}

async function copyDir(source: string, target: string): Promise<void> {
	await fs.mkdir(target, { recursive: true })
	const entries = await fs.readdir(source, { withFileTypes: true })
	for (const entry of entries) {
		const src = path.join(source, entry.name)
		const dst = path.join(target, entry.name)
		if (entry.isDirectory()) {
			await copyDir(src, dst)
			continue
		}
		if (!entry.isFile() || (await exists(dst))) {
			continue
		}
		await fs.copyFile(src, dst)
		if (entry.name.endsWith(".py") || entry.name.endsWith(".sh")) {
			await fs.chmod(dst, 0o755).catch(() => undefined)
		}
	}
}
