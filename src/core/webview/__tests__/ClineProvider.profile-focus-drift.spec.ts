// npx vitest run core/webview/__tests__/ClineProvider.profile-focus-drift.spec.ts
//
// Regression tests for defect 1 (twelfth feedback round): while
// activateProviderProfile awaits, a new conversation can be created and pushed
// onto the task stack. The old code then wrote the newly activated profile
// into the PREVIOUS conversation's sticky profile (focus drift pollution).
// ClineProvider is too heavyweight to instantiate in unit tests, so these
// tests assert the required guard structure directly against the source.

import * as fs from "fs"
import * as path from "path"

const sourcePath = path.resolve(__dirname, "../ClineProvider.ts")

describe("ClineProvider - provider profile focus drift", () => {
	let source: string

	beforeAll(() => {
		source = fs.readFileSync(sourcePath, "utf8")
	})

	it("activateProviderProfile guards sticky write and handler rebuild against focus drift", () => {
		// The guard must capture the sticky target before any await and compare
		// the reference after the awaits. Since 9.1.5 the capture uses
		// resolveStickyTaskTarget(), which also refuses the stack-top fallback
		// while a new conversation is pending (pollution guard).
		expect(source).toContain("const focusedTaskAtEntry = this.resolveStickyTaskTarget()")
		expect(source).toContain("const focusedTaskNow = this.resolveStickyTaskTarget()")
		expect(source).toContain("const focusHeld = focusedTaskNow === focusedTaskAtEntry")

		const fnStart = source.indexOf("async activateProviderProfile(")
		expect(fnStart).toBeGreaterThan(-1)
		const fnEnd = source.indexOf("async updateCustomInstructions", fnStart)
		const fnBody = source.slice(fnStart, fnEnd)

		// A user-initiated activation that finishes after the user switched
		// onto another conversation (typically a subagent) must not rewrite
		// the global/UI provider. Restoration still may, because that IS the
		// focused chat.
		expect(fnBody).toContain("if (focusHeld || !persistTaskHistory)")
		expect(fnBody).toContain("if (focusHeld)")
		expect(fnBody).toContain("this.updateTaskApiHandlerIfNeeded(providerSettings")
		expect(fnBody).toContain("persistStickyProviderProfileToCurrentTask(name, focusedTaskAtEntry)")
		expect(fnBody).not.toContain("if (focusedTaskNow === focusedTaskAtEntry) {")
	})

	it("upsertProviderProfile does not rewrite the global provider after focus drifts to a subagent", () => {
		const fnStart = source.indexOf("async upsertProviderProfile(")
		expect(fnStart).toBeGreaterThan(-1)
		const fnEnd = source.indexOf("async deleteProviderProfile", fnStart)
		const fnBody = source.slice(fnStart, fnEnd)

		expect(fnBody).toContain("const focusedTaskAtEntry = this.resolveStickyTaskTarget()")
		expect(fnBody).toContain("const focusHeld = this.resolveStickyTaskTarget() === focusedTaskAtEntry")
		expect(fnBody).toContain("persistStickyProviderProfileToCurrentTask(name, focusedTaskAtEntry)")
		expect(fnBody).toContain("if (focusHeld) {")
		expect(fnBody).toContain("focusedTaskAtEntry.updateApiConfiguration(providerSettings)")
	})

	it("webview state overlays the focused conversation's sticky provider", () => {
		expect(source).toContain("focusedChatTask.apiConfiguration ?? apiConfiguration")
		expect(source).toContain("this.resolveFocusedStickyProfileName(focusedChatTask)")
		expect(source).toContain("currentApiConfigName: postedApiConfigName ?? \"default\"")
		// A focused nameless child must not fall the chrome name back onto the
		// leftover globally-active provider from the unrelated chat just left.
		expect(source).not.toContain(
			"this.resolveFocusedStickyProfileName(focusedChatTask) ?? currentApiConfigName",
		)
	})

	it("restoreFocusedTaskProviderProfile re-checks focus after each await", () => {
		const fnStart = source.indexOf("private async restoreFocusedTaskProviderProfile")
		expect(fnStart).toBeGreaterThan(-1)
		const fnEnd = source.indexOf("activateProviderProfile", fnStart)
		expect(fnEnd).toBeGreaterThan(fnStart)
		const fnBody = source.slice(fnStart, fnEnd)

		// Focus must be captured before the first await and re-verified after
		// every subsequent await. Since 9.1.5 both capture and re-checks go
		// through resolveStickyTaskTarget() (pending-conversation safe).
		expect(fnBody).toContain("const taskAtEntry = this.resolveStickyTaskTarget()")
		expect((fnBody.match(/this\.resolveStickyTaskTarget\(\) !== taskAtEntry/g) ?? []).length).toBeGreaterThanOrEqual(
			2,
		)
	})

	it("showTaskWithId registers the rail conversation even when history loading fails", () => {
		const fnStart = source.indexOf("async showTaskWithId")
		expect(fnStart).toBeGreaterThan(-1)
		const fnEnd = source.indexOf("async exportTaskWithId", fnStart)
		const fnBody = source.slice(fnStart, fnEnd)

		// History load must be tolerant (try/catch) and the rail registration
		// must happen afterwards regardless of history load success.
		expect(fnBody).toContain("catch (historyError)")
		const catchIndex = fnBody.indexOf("catch (historyError)")
		const ensureIndex = fnBody.indexOf("await this.parallelManager.ensureTaskConversation")
		expect(ensureIndex).toBeGreaterThan(catchIndex)
		// Workspace must fall back to the provider cwd so the conversation
		// groups under a real folder instead of a ghost path.
		expect(fnBody).toContain("taskWorkspace || this.cwd")
	})
})
