import { render, screen, fireEvent } from "@/utils/test-utils"
import { UserMessageRail } from "../UserMessageRail"
import type { ClineMessage } from "@roo-code/types"

const msg = (ts: number, say: string, text: string): ClineMessage =>
	({ ts, type: "say", say, text }) as unknown as ClineMessage

describe("UserMessageRail", () => {
	const onJump = vi.fn()

	beforeEach(() => {
		vi.clearAllMocks()
	})

	test("renders nothing without user messages", () => {
		const { container } = render(
			<UserMessageRail messages={[msg(1, "text", "assistant output")]} onJump={onJump} />,
		)
		expect(container).toBeEmptyDOMElement()
	})

	test("renders a tick even when the only completed messages are user messages", () => {
		render(<UserMessageRail messages={[msg(1, "user_feedback", "only me")]} onJump={onJump} />)
		expect(screen.getAllByTestId("user-message-rail-tick")).toHaveLength(1)
	})

	test("renders one tick per user_feedback including the in-flight send", () => {
		const messages = [
			msg(1, "text", "assistant"),
			msg(2, "user_feedback", "first question"),
			msg(3, "api_req_started", ""),
			msg(4, "user_feedback", "second question"),
			msg(5, "user_feedback", "streaming...") as ClineMessage,
		]
		;(messages[4] as any).partial = true

		render(<UserMessageRail messages={messages} onJump={onJump} />)
		const ticks = screen.getAllByTestId("user-message-rail-tick")
		expect(ticks).toHaveLength(3)
	})

	test("merges a live local send onto host ticks immediately", () => {
		const live = msg(90, "user_feedback", "just sent")
		;(live as any).partial = true
		render(
			<UserMessageRail
				messages={[msg(1, "text", "assistant"), live]}
				ticks={[{ ts: 10, index: 2, preview: "older question" }]}
				totalCount={100}
				onJump={onJump}
			/>,
		)
		expect(screen.getAllByTestId("user-message-rail-tick")).toHaveLength(2)
	})

	test("clicking a tick jumps by timestamp, not compacted list index", () => {
		const messages = [msg(1, "text", "hi"), msg(2, "user_feedback", "fix it"), msg(3, "text", "ok")]
		render(<UserMessageRail messages={messages} onJump={onJump} />)

		fireEvent.click(screen.getByTestId("user-message-rail-tick"))
		expect(onJump).toHaveBeenCalledWith(2)
	})

	test("host ticks render the full-history index even when the body window omits them", () => {
		render(
			<UserMessageRail
				messages={[msg(90, "text", "live tail")]}
				ticks={[
					{ ts: 10, index: 2, preview: "first question" },
					{ ts: 50, index: 40, preview: "later question" },
				]}
				totalCount={100}
				onJump={onJump}
			/>,
		)
		expect(screen.getAllByTestId("user-message-rail-tick")).toHaveLength(2)

		fireEvent.click(screen.getAllByTestId("user-message-rail-tick")[0])
		expect(onJump).toHaveBeenCalledWith(10)
	})

	test("paged body rows do not overwrite host absolute indices", () => {
		render(
			<UserMessageRail
				messages={[
					msg(10, "user_feedback", "first question"),
					msg(50, "user_feedback", "later question"),
				]}
				ticks={[
					{ ts: 10, index: 2, preview: "first question" },
					{ ts: 50, index: 40, preview: "later question" },
				]}
				totalCount={100}
				onJump={onJump}
			/>,
		)
		const ticks = screen.getAllByTestId("user-message-rail-tick")
		expect(ticks).toHaveLength(2)
		expect(parseFloat(ticks[0]!.style.top)).toBeLessThan(parseFloat(ticks[1]!.style.top))
		expect(parseFloat(ticks[1]!.style.top)).toBeGreaterThan(30)
	})

	test("keeps every dense tick visible instead of stacking them at the bottom", () => {
		const ticks = Array.from({ length: 20 }, (_, i) => ({
			ts: i + 1,
			index: 80 + i,
			preview: `q${i}`,
		}))
		render(<UserMessageRail ticks={ticks} totalCount={100} onJump={onJump} />)
		const nodes = screen.getAllByTestId("user-message-rail-tick")
		expect(nodes).toHaveLength(20)
		const tops = nodes.map((node) => parseFloat(node.style.top))
		expect(new Set(tops).size).toBe(20)
		expect(Math.min(...tops)).toBeGreaterThanOrEqual(2)
		expect(Math.max(...tops)).toBeLessThanOrEqual(98)
	})

	test("renders each tick as a horizontal line instead of a vertical bar", () => {
		render(<UserMessageRail messages={[msg(1, "user_feedback", "only me")]} onJump={onJump} />)
		const line = screen.getByTestId("user-message-rail-tick").querySelector("span")
		expect(line).toHaveClass("h-px")
		expect(line).toHaveClass("w-full")
	})

	test("mounts a single preview overlay only while a tick is hovered", () => {
		const messages = [
			msg(1, "user_feedback", "first question"),
			msg(2, "text", "assistant"),
			msg(3, "user_feedback", "second question"),
		]
		render(<UserMessageRail messages={messages} onJump={onJump} />)

		expect(screen.queryByTestId("user-message-rail-preview")).not.toBeInTheDocument()

		const ticks = screen.getAllByTestId("user-message-rail-tick")
		fireEvent.mouseEnter(ticks[0])
		expect(screen.getByTestId("user-message-rail-preview")).toHaveTextContent("first question")

		fireEvent.mouseEnter(ticks[1])
		expect(screen.getAllByTestId("user-message-rail-preview")).toHaveLength(1)
		expect(screen.getByTestId("user-message-rail-preview")).toHaveTextContent("second question")

		fireEvent.mouseLeave(screen.getByTestId("user-message-rail"))
		expect(screen.queryByTestId("user-message-rail-preview")).not.toBeInTheDocument()
	})
})
