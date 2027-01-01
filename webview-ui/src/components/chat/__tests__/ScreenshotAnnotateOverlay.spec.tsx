// kilocode_change - new file
import { render, screen, fireEvent, waitFor } from "@testing-library/react"
import { ScreenshotAnnotateOverlay } from "../ScreenshotAnnotateOverlay"

vi.mock("react-i18next", () => ({
	useTranslation: () => ({
		t: (key: string) => key,
	}),
}))

vi.mock("../screenshotAnnotate", async () => {
	const actual = await vi.importActual<typeof import("../screenshotAnnotate")>("../screenshotAnnotate")
	return {
		...actual,
		loadHtmlImage: vi.fn(async () => {
			const img = {
				naturalWidth: 100,
				naturalHeight: 80,
				width: 100,
				height: 80,
			} as HTMLImageElement
			return img
		}),
		compositeAnnotation: vi.fn(async () => "data:image/png;base64,annotated"),
		drawAnnotationScene: vi.fn(),
	}
})

describe("ScreenshotAnnotateOverlay", () => {
	it("renders tools, prompt box, and add-to-chat when an image is present", () => {
		render(<ScreenshotAnnotateOverlay image="data:image/png;base64,raw" onClose={vi.fn()} onAddToChat={vi.fn()} />)

		expect(screen.getByTestId("screenshot-annotate-overlay")).toBeInTheDocument()
		expect(screen.getByTestId("screenshot-tool-pen")).toBeInTheDocument()
		expect(screen.getByTestId("screenshot-tool-rect")).toBeInTheDocument()
		expect(screen.getByTestId("screenshot-tool-ellipse")).toBeInTheDocument()
		expect(screen.getByTestId("screenshot-tool-arrow")).toBeInTheDocument()
		expect(screen.getByTestId("screenshot-tool-text")).toBeInTheDocument()
		expect(screen.getByTestId("screenshot-tool-select")).toBeInTheDocument()
		expect(screen.getByTestId("screenshot-annotate-prompt")).toBeInTheDocument()
		expect(screen.getByTestId("screenshot-annotate-add")).toHaveTextContent("screenshotAnnotate.addToChat")
	})

	it("does not render when image is null", () => {
		const { container } = render(<ScreenshotAnnotateOverlay image={null} onClose={vi.fn()} onAddToChat={vi.fn()} />)
		expect(container).toBeEmptyDOMElement()
	})

	it("closes from the cancel button", () => {
		const onClose = vi.fn()
		render(<ScreenshotAnnotateOverlay image="data:image/png;base64,raw" onClose={onClose} onAddToChat={vi.fn()} />)
		fireEvent.click(screen.getByTestId("screenshot-annotate-cancel"))
		expect(onClose).toHaveBeenCalledTimes(1)
	})

	it("adds the annotated image and prompt to chat", async () => {
		const onAddToChat = vi.fn()
		render(
			<ScreenshotAnnotateOverlay image="data:image/png;base64,raw" onClose={vi.fn()} onAddToChat={onAddToChat} />,
		)

		fireEvent.change(screen.getByTestId("screenshot-annotate-prompt"), {
			target: { value: "fix this button" },
		})
		fireEvent.click(screen.getByTestId("screenshot-annotate-add"))

		await waitFor(() => {
			expect(onAddToChat).toHaveBeenCalledWith({
				image: "data:image/png;base64,annotated",
				prompt: "fix this button",
			})
		})
	})

	it("opens an in-image text editor after drawing a text box", async () => {
		render(<ScreenshotAnnotateOverlay image="data:image/png;base64,raw" onClose={vi.fn()} onAddToChat={vi.fn()} />)

		const canvas = screen.getByTestId("screenshot-annotate-canvas") as HTMLCanvasElement
		Object.defineProperty(canvas, "clientWidth", { configurable: true, value: 100 })
		Object.defineProperty(canvas, "clientHeight", { configurable: true, value: 80 })
		canvas.getBoundingClientRect = () =>
			({
				left: 0,
				top: 0,
				width: 100,
				height: 80,
				right: 100,
				bottom: 80,
				x: 0,
				y: 0,
				toJSON: () => ({}),
			}) as DOMRect
		canvas.setPointerCapture = vi.fn()

		fireEvent.click(screen.getByTestId("screenshot-tool-text"))
		fireEvent.pointerDown(canvas, { clientX: 10, clientY: 10, pointerId: 1 })
		fireEvent.pointerMove(canvas, { clientX: 70, clientY: 50, pointerId: 1 })
		fireEvent.pointerUp(canvas, { pointerId: 1 })

		const editor = await screen.findByTestId("screenshot-annotate-text-input")
		expect(editor.tagName).toBe("TEXTAREA")
		fireEvent.change(editor, { target: { value: "标注文字" } })
		expect(editor).toHaveValue("标注文字")
	})
})
