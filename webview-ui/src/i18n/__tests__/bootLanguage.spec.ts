// kilocode_change - new file
// pnpm --filter @roo-code/vscode-webview test src/i18n/__tests__/bootLanguage.spec.ts

import { getWebviewBootLanguage } from "../bootLanguage"

describe("getWebviewBootLanguage", () => {
	const original = (window as Window & { __DEEPTASK_LANGUAGE__?: unknown }).__DEEPTASK_LANGUAGE__

	afterEach(() => {
		;(window as Window & { __DEEPTASK_LANGUAGE__?: unknown }).__DEEPTASK_LANGUAGE__ = original
	})

	it("uses the host HTML language so a recycle does not boot as en then flip to zh-CN", () => {
		;(window as Window & { __DEEPTASK_LANGUAGE__?: unknown }).__DEEPTASK_LANGUAGE__ = "zh-CN"
		expect(getWebviewBootLanguage()).toBe("zh-CN")
	})

	it("falls back to en when the host did not inject a language", () => {
		delete (window as Window & { __DEEPTASK_LANGUAGE__?: unknown }).__DEEPTASK_LANGUAGE__
		expect(getWebviewBootLanguage()).toBe("en")
	})

	it("ignores a non-string injected value", () => {
		;(window as Window & { __DEEPTASK_LANGUAGE__?: unknown }).__DEEPTASK_LANGUAGE__ = 12
		expect(getWebviewBootLanguage("zh-CN")).toBe("zh-CN")
	})
})
