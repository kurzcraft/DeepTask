import { useMemo, useState } from "react"
import type { ClineMessage } from "@roo-code/types"

import { cn } from "@/lib/utils"

export interface UserMessageRailTick {
	ts: number
	index: number
	preview: string
}

interface UserMessageRailProps {
	/** Visible rows; used only when host ticks are absent. */
	messages?: ClineMessage[]
	/** Full-history light index from the host. Preview is already capped. */
	ticks?: UserMessageRailTick[]
	/** Stored transcript length for tick placement. */
	totalCount?: number
	onJump: (ts: number) => void
	className?: string
}

function ticksFromMessages(
	messages: ClineMessage[],
	startIndex = 0,
): UserMessageRailTick[] {
	const ticks: UserMessageRailTick[] = []
	for (let index = 0; index < messages.length; index++) {
		const message = messages[index]!
		if (message.type === "say" && message.say === "user_feedback") {
			const text = typeof message.text === "string" ? message.text.replace(/\s+/g, " ").trim() : ""
			ticks.push({
				ts: message.ts,
				index: startIndex + index,
				preview: text || "(empty message)",
			})
		}
	}
	return ticks
}

function mergeHostAndLocalTicks(
	hostTicks: UserMessageRailTick[] | undefined,
	messages: ClineMessage[] | undefined,
	totalCount?: number,
): UserMessageRailTick[] {
	const rows = messages ?? []
	const startIndex =
		typeof totalCount === "number" && totalCount > rows.length
			? totalCount - rows.length
			: 0
	const local = ticksFromMessages(rows, startIndex)
	if (!hostTicks || hostTicks.length === 0) {
		return local
	}
	const byTs = new Map<number, UserMessageRailTick>()
	for (const tick of hostTicks) {
		byTs.set(tick.ts, tick)
	}
	for (const tick of local) {
		const existing = byTs.get(tick.ts)
		if (!existing) {
			byTs.set(tick.ts, tick)
			continue
		}
		// Host ticks carry absolute source indices. A paged body window must
		// not replace those with page-relative positions, or recent rows
		// collapse to the top of the rail and vanish under min-gap stacking.
		byTs.set(tick.ts, {
			...existing,
			preview:
				tick.preview && tick.preview !== "(empty message)"
					? tick.preview
					: existing.preview,
		})
	}
	return Array.from(byTs.values()).sort((a, b) => a.index - b.index || a.ts - b.ts)
}

/**
 * Scrollbar-like quick-jump rail for user messages (kilocode_change).
 * One horizontal line per user-sent message, positioned along the
 * full stored conversation. Hovering a line shows the capped preview
 * to the right of the strip; clicking jumps by timestamp inside the
 * same continuous Virtuoso list.
 *
 * Preview content is a single overlay (not a Tooltip per tick) so long
 * conversations do not mount N 2000-char tooltip trees.
 */
export const UserMessageRail = ({ messages, ticks, totalCount, onJump, className }: UserMessageRailProps) => {
	const [hoveredTs, setHoveredTs] = useState<number | null>(null)

	const userMessages = useMemo(
		() => mergeHostAndLocalTicks(ticks, messages, totalCount),
		[ticks, messages, totalCount],
	)

	const hovered = useMemo(
		() => (hoveredTs == null ? undefined : userMessages.find((tick) => tick.ts === hoveredTs)),
		[hoveredTs, userMessages],
	)

	if (userMessages.length === 0) {
		return null
	}

	const last = userMessages[userMessages.length - 1]
	const span = Math.max(
		1,
		(totalCount && totalCount > 0 ? totalCount : (messages?.length ?? userMessages.length)) - 1,
	)

	const minGap = 2.2
	const rawTops = userMessages.map((tick) => Math.min(98, Math.max(2, (tick.index / span) * 100)))
	const spacedTops: number[] = new Array(rawTops.length)
	const lastOrder = rawTops.length - 1
	spacedTops[lastOrder] = rawTops[lastOrder]!
	for (let order = lastOrder - 1; order >= 0; order--) {
		spacedTops[order] = Math.min(rawTops[order]!, spacedTops[order + 1]! - minGap)
	}
	if (spacedTops[0]! < 2) {
		const fitGap = lastOrder > 0 ? 96 / lastOrder : 0
		for (let order = 0; order <= lastOrder; order++) {
			spacedTops[order] = 2 + order * fitGap
		}
	}

	const hoveredOrder = hovered ? userMessages.findIndex((tick) => tick.ts === hovered.ts) : -1
	const hoveredTop = hoveredOrder >= 0 ? spacedTops[hoveredOrder] : 8

	return (
		<div
			data-testid="user-message-rail"
			className={cn(
				"relative w-3 shrink-0 self-stretch min-h-0",
				"border-r border-vscode-panel-border/60 bg-vscode-sideBar-background/40",
				className,
			)}
			onMouseLeave={() => setHoveredTs(null)}>
			{userMessages.map((tick, order) => {
				const top = spacedTops[order]
				return (
					<button
						key={tick.ts}
						aria-label="Jump to user message"
						onClick={() => onJump(tick.ts)}
						onMouseEnter={() => setHoveredTs(tick.ts)}
						onFocus={() => setHoveredTs(tick.ts)}
						onBlur={() => setHoveredTs((current) => (current === tick.ts ? null : current))}
						className="group absolute left-0 right-0 h-2.5 -translate-y-1/2 flex items-center justify-center px-0.5"
						style={{ top: `${top}%` }}
						data-testid="user-message-rail-tick">
						<span
							className={cn(
								"block w-full h-px rounded-none",
								"bg-vscode-descriptionForeground/80",
								"group-hover:bg-vscode-focusBorder group-hover:h-0.5",
								tick === last && "bg-vscode-focusBorder/80",
							)}
						/>
					</button>
				)
			})}
			{hovered ? (
				<div
					data-testid="user-message-rail-preview"
					className="pointer-events-none absolute left-full z-20 ml-2 max-w-[360px] whitespace-pre-wrap break-words rounded border border-vscode-panel-border bg-vscode-editorHoverWidget-background px-2 py-1.5 text-left text-xs text-vscode-editorHoverWidget-foreground shadow-md"
					style={{ top: `${Math.min(88, Math.max(2, hoveredTop))}%` }}>
					{hovered.preview || "(empty message)"}
				</div>
			) : null}
		</div>
	)
}
