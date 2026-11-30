import { memo } from "react"
import { useTranslation } from "react-i18next"
import { Check, Copy } from "lucide-react"

import { StandardTooltip } from "@src/components/ui"
import { useClipboard } from "@src/components/ui/hooks"
import { cn } from "@src/lib/utils"

interface CopyUserPromptButtonProps {
	text?: string
	className?: string
}

export const CopyUserPromptButton = memo(({ text, className }: CopyUserPromptButtonProps) => {
	const { t } = useTranslation()
	const { isCopied, copy } = useClipboard()

	if (!text) {
		return null
	}

	return (
		<StandardTooltip content={isCopied ? t("chat:copied") : t("chat:copyPrompt")}>
			<button
				type="button"
				data-testid="copy-user-prompt"
				aria-label={t("chat:copyPrompt")}
				className={cn(
					"shrink-0 cursor-pointer bg-transparent border-none p-0 opacity-70 hover:opacity-100",
					className,
				)}
				onClick={(event) => {
					event.stopPropagation()
					if (!isCopied) {
						copy(text)
					}
				}}>
				{isCopied ? (
					<Check className="w-4 h-4" aria-hidden="true" />
				) : (
					<Copy className="w-4 h-4" aria-hidden="true" />
				)}
			</button>
		</StandardTooltip>
	)
})
