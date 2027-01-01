// kilocode_change - new file
import {
	createShapeId,
	handlePoints,
	hitHandle,
	hitTest,
	imageRectToView,
	moveShape,
	normalizeRect,
	resizeShape,
	shapeBounds,
	viewToImage,
	type AnnotateShape,
} from "../screenshotAnnotate"

describe("screenshotAnnotate geometry", () => {
	it("normalizes inverted rects", () => {
		expect(normalizeRect(10, 10, -8, -4)).toEqual({ x: 2, y: 6, w: 8, h: 4 })
	})

	it("computes bounds for pen, arrow, and rect", () => {
		const pen: AnnotateShape = {
			id: "p",
			type: "pen",
			color: "#ef4444",
			strokeWidth: 2,
			points: [
				{ x: 1, y: 5 },
				{ x: 9, y: 1 },
			],
		}
		expect(shapeBounds(pen)).toEqual({ x: 1, y: 1, w: 8, h: 4 })

		const arrow: AnnotateShape = {
			id: "a",
			type: "arrow",
			color: "#ef4444",
			strokeWidth: 2,
			x1: 20,
			y1: 10,
			x2: 4,
			y2: 18,
		}
		expect(shapeBounds(arrow)).toEqual({ x: 4, y: 10, w: 16, h: 8 })
	})

	it("hits pen strokes and misses far points", () => {
		const pen: AnnotateShape = {
			id: "p",
			type: "pen",
			color: "#ef4444",
			strokeWidth: 2,
			points: [
				{ x: 0, y: 0 },
				{ x: 10, y: 0 },
			],
		}
		expect(hitTest(pen, { x: 5, y: 1 }, 2)).toBe(true)
		expect(hitTest(pen, { x: 5, y: 20 }, 2)).toBe(false)
	})

	it("hits ellipse interiors and misses outside", () => {
		const ellipse: AnnotateShape = {
			id: "e",
			type: "ellipse",
			color: "#22c55e",
			strokeWidth: 2,
			x: 0,
			y: 0,
			w: 20,
			h: 10,
		}
		expect(hitTest(ellipse, { x: 10, y: 5 }, 0)).toBe(true)
		expect(hitTest(ellipse, { x: 19, y: 9 }, 0)).toBe(false)
	})

	it("moves and resizes a text box", () => {
		const box: AnnotateShape = {
			id: "t",
			type: "text",
			color: "#f8fafc",
			strokeWidth: 2,
			x: 10,
			y: 20,
			w: 40,
			h: 16,
			text: "hi",
		}
		expect(moveShape(box, 5, -3)).toMatchObject({ x: 15, y: 17, w: 40, h: 16 })
		expect(resizeShape(box, "se", 10, 4)).toMatchObject({ x: 10, y: 20, w: 50, h: 20 })
		expect(resizeShape(box, "nw", -4, -2)).toMatchObject({ x: 6, y: 18, w: 44, h: 18 })
	})

	it("exposes eight resize handles around bounds", () => {
		const handles = handlePoints({ x: 0, y: 0, w: 10, h: 10 })
		expect(handles.nw).toEqual({ x: 0, y: 0 })
		expect(handles.se).toEqual({ x: 10, y: 10 })
		expect(hitHandle({ x: 0, y: 0, w: 10, h: 10 }, { x: 10, y: 10 })).toBe("se")
		expect(hitHandle({ x: 0, y: 0, w: 10, h: 10 }, { x: 50, y: 50 })).toBeNull()
	})

	it("maps view clicks onto the letterboxed image", () => {
		const point = viewToImage(25, 20, { left: 0, top: 0, width: 100, height: 80 }, 200, 100)
		// scale=min(100/200,80/100)=0.5, display 100x50, y-offset 15 → (25,20) maps to (50,10)
		expect(point).toEqual({ x: 50, y: 10 })
	})

	it("maps image text boxes back onto the letterboxed view", () => {
		const box = imageRectToView({ x: 50, y: 10, w: 40, h: 20 }, { width: 100, height: 80 }, 200, 100)
		expect(box).toEqual({ left: 25, top: 20, width: 20, height: 10, scale: 0.5 })
	})

	it("creates unique shape ids", () => {
		expect(createShapeId()).not.toEqual(createShapeId())
	})
})
