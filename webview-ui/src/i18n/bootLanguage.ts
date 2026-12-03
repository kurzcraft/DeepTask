// kilocode_change - new file
import { isLanguage, type Language } from "@roo-code/types"

/**
 * Language injected by the host into the webview document so i18n does not
 * boot as `en` and then flip to zh-CN. That flip dual-renders the 90%
 * memory banner after a document recycle.
 */
export function getWebviewBootLanguage(fallback: Language = "en"): Language {
	if (typeof window === "undefined") {
		return fallback
	}

	const value = (window as Window & { __DEEPTASK_LANGUAGE__?: unknown }).__DEEPTASK_LANGUAGE__
	return typeof value === "string" && isLanguage(value) ? value : fallback
}
