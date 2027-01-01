// kilocode_change - new file
export type AnnotateTool = "select" | "pen" | "rect" | "ellipse" | "arrow" | "text"

export type ResizeHandle = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w"

export interface Point {
	x: number
	y: number
}

export interface Bounds {
	x: number
	y: number
	w: number
	h: number
}

interface BaseShape {
	id: string
	color: string
	strokeWidth: number
}

export type AnnotateShape =
	| (BaseShape & { type: "pen"; points: Point[] })
	| (BaseShape & { type: "rect"; x: number; y: number; w: number; h: number })
	| (BaseShape & { type: "ellipse"; x: number; y: number; w: number; h: number })
	| (BaseShape & { type: "arrow"; x1: number; y1: number; x2: number; y2: number })
	| (BaseShape & { type: "text"; x: number; y: number; w: number; h: number; text: string })

export const ANNOTATE_COLORS = ["#ef4444", "#eab308", "#22c55e", "#3b82f6", "#f8fafc"] as const
export const ANNOTATE_STROKES = [2, 4, 8] as const
export const HANDLE_SIZE = 8
export const HIT_SLOP = 6

export function createShapeId(): string {
	return `s-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

export function normalizeRect(x: number, y: number, w: number, h: number): Bounds {
	if (w < 0) {
		x += w
		w = -w
	}
	if (h < 0) {
		y += h
		h = -h
	}
	return { x, y, w, h }
}

export function shapeBounds(shape: AnnotateShape): Bounds {
	switch (shape.type) {
		case "pen": {
			if (shape.points.length === 0) {
				return { x: 0, y: 0, w: 0, h: 0 }
			}
			let minX = Infinity
			let minY = Infinity
			let maxX = -Infinity
			let maxY = -Infinity
			for (const p of shape.points) {
				minX = Math.min(minX, p.x)
				minY = Math.min(minY, p.y)
				maxX = Math.max(maxX, p.x)
				maxY = Math.max(maxY, p.y)
			}
			return { x: minX, y: minY, w: maxX - minX, h: maxY - minY }
		}
		case "arrow":
			return normalizeRect(shape.x1, shape.y1, shape.x2 - shape.x1, shape.y2 - shape.y1)
		case "rect":
		case "ellipse":
		case "text":
			return normalizeRect(shape.x, shape.y, shape.w, shape.h)
	}
}

function distance(a: Point, b: Point): number {
	return Math.hypot(a.x - b.x, a.y - b.y)
}

function distanceToSegment(p: Point, a: Point, b: Point): number {
	const dx = b.x - a.x
	const dy = b.y - a.y
	const len2 = dx * dx + dy * dy
	if (len2 === 0) {
		return distance(p, a)
	}
	const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2))
	return distance(p, { x: a.x + t * dx, y: a.y + t * dy })
}

export function hitTest(shape: AnnotateShape, p: Point, slop = HIT_SLOP): boolean {
	switch (shape.type) {
		case "pen": {
			for (let i = 1; i < shape.points.length; i++) {
				if (distanceToSegment(p, shape.points[i - 1], shape.points[i]) <= slop + shape.strokeWidth) {
					return true
				}
			}
			return shape.points.some((pt) => distance(p, pt) <= slop + shape.strokeWidth)
		}
		case "arrow":
			return (
				distanceToSegment(p, { x: shape.x1, y: shape.y1 }, { x: shape.x2, y: shape.y2 }) <=
				slop + shape.strokeWidth
			)
		case "rect":
		case "text": {
			const b = shapeBounds(shape)
			return p.x >= b.x - slop && p.x <= b.x + b.w + slop && p.y >= b.y - slop && p.y <= b.y + b.h + slop
		}
		case "ellipse": {
			const b = shapeBounds(shape)
			if (b.w <= 0 || b.h <= 0) {
				return false
			}
			const nx = (p.x - (b.x + b.w / 2)) / (b.w / 2 + slop)
			const ny = (p.y - (b.y + b.h / 2)) / (b.h / 2 + slop)
			return nx * nx + ny * ny <= 1
		}
	}
}

export function handlePoints(bounds: Bounds): Record<ResizeHandle, Point> {
	const { x, y, w, h } = bounds
	return {
		nw: { x, y },
		n: { x: x + w / 2, y },
		ne: { x: x + w, y },
		e: { x: x + w, y: y + h / 2 },
		se: { x: x + w, y: y + h },
		s: { x: x + w / 2, y: y + h },
		sw: { x, y: y + h },
		w: { x, y: y + h / 2 },
	}
}

export function hitHandle(bounds: Bounds, p: Point, size = HANDLE_SIZE): ResizeHandle | null {
	const handles = handlePoints(bounds)
	let best: ResizeHandle | null = null
	let bestDist = size
	for (const [name, pt] of Object.entries(handles) as Array<[ResizeHandle, Point]>) {
		const dist = Math.max(Math.abs(p.x - pt.x), Math.abs(p.y - pt.y))
		if (dist <= bestDist) {
			best = name
			bestDist = dist
		}
	}
	return best
}

export function moveShape(shape: AnnotateShape, dx: number, dy: number): AnnotateShape {
	switch (shape.type) {
		case "pen":
			return { ...shape, points: shape.points.map((p) => ({ x: p.x + dx, y: p.y + dy })) }
		case "arrow":
			return { ...shape, x1: shape.x1 + dx, y1: shape.y1 + dy, x2: shape.x2 + dx, y2: shape.y2 + dy }
		case "rect":
		case "ellipse":
		case "text":
			return { ...shape, x: shape.x + dx, y: shape.y + dy }
	}
}

function resizeBounds(bounds: Bounds, handle: ResizeHandle, dx: number, dy: number): Bounds {
	let { x, y, w, h } = bounds
	switch (handle) {
		case "nw":
			x += dx
			y += dy
			w -= dx
			h -= dy
			break
		case "n":
			y += dy
			h -= dy
			break
		case "ne":
			y += dy
			w += dx
			h -= dy
			break
		case "e":
			w += dx
			break
		case "se":
			w += dx
			h += dy
			break
		case "s":
			h += dy
			break
		case "sw":
			x += dx
			w -= dx
			h += dy
			break
		case "w":
			x += dx
			w -= dx
			break
	}
	return normalizeRect(x, y, w, h)
}

export function resizeShape(shape: AnnotateShape, handle: ResizeHandle, dx: number, dy: number): AnnotateShape {
	const before = shapeBounds(shape)
	const after = resizeBounds(before, handle, dx, dy)
	if (after.w < 4 || after.h < 4) {
		return shape
	}
	switch (shape.type) {
		case "rect":
		case "ellipse":
		case "text":
			return { ...shape, x: after.x, y: after.y, w: after.w, h: after.h }
		case "arrow": {
			const fromStart = handle === "nw" || handle === "w" || handle === "sw" || handle === "n"
			if (fromStart) {
				return { ...shape, x1: after.x, y1: after.y, x2: after.x + after.w, y2: after.y + after.h }
			}
			return { ...shape, x2: after.x + after.w, y2: after.y + after.h, x1: after.x, y1: after.y }
		}
		case "pen": {
			if (before.w === 0 || before.h === 0) {
				return moveShape(shape, after.x - before.x, after.y - before.y)
			}
			const sx = after.w / before.w
			const sy = after.h / before.h
			return {
				...shape,
				points: shape.points.map((p) => ({
					x: after.x + (p.x - before.x) * sx,
					y: after.y + (p.y - before.y) * sy,
				})),
			}
		}
	}
}

export function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
	const lines: string[] = []
	for (const paragraph of text.split("\n")) {
		if (!paragraph) {
			lines.push("")
			continue
		}
		let current = ""
		for (const ch of paragraph) {
			const next = current + ch
			if (ctx.measureText(next).width > maxWidth && current) {
				lines.push(current)
				current = ch
			} else {
				current = next
			}
		}
		lines.push(current)
	}
	return lines
}

export function drawShape(ctx: CanvasRenderingContext2D, shape: AnnotateShape, selected = false): void {
	ctx.save()
	ctx.strokeStyle = shape.color
	ctx.fillStyle = shape.color
	ctx.lineWidth = shape.strokeWidth
	ctx.lineCap = "round"
	ctx.lineJoin = "round"
	switch (shape.type) {
		case "pen": {
			if (shape.points.length === 0) {
				break
			}
			ctx.beginPath()
			ctx.moveTo(shape.points[0].x, shape.points[0].y)
			for (let i = 1; i < shape.points.length; i++) {
				ctx.lineTo(shape.points[i].x, shape.points[i].y)
			}
			ctx.stroke()
			break
		}
		case "rect": {
			const b = shapeBounds(shape)
			ctx.strokeRect(b.x, b.y, b.w, b.h)
			break
		}
		case "ellipse": {
			const b = shapeBounds(shape)
			ctx.beginPath()
			ctx.ellipse(b.x + b.w / 2, b.y + b.h / 2, Math.max(0, b.w / 2), Math.max(0, b.h / 2), 0, 0, Math.PI * 2)
			ctx.stroke()
			break
		}
		case "arrow": {
			const { x1, y1, x2, y2 } = shape
			ctx.beginPath()
			ctx.moveTo(x1, y1)
			ctx.lineTo(x2, y2)
			ctx.stroke()
			const angle = Math.atan2(y2 - y1, x2 - x1)
			const head = 10 + shape.strokeWidth * 2
			ctx.beginPath()
			ctx.moveTo(x2, y2)
			ctx.lineTo(x2 - head * Math.cos(angle - Math.PI / 6), y2 - head * Math.sin(angle - Math.PI / 6))
			ctx.moveTo(x2, y2)
			ctx.lineTo(x2 - head * Math.cos(angle + Math.PI / 6), y2 - head * Math.sin(angle + Math.PI / 6))
			ctx.stroke()
			break
		}
		case "text": {
			const b = shapeBounds(shape)
			ctx.font = `${Math.max(12, 12 + shape.strokeWidth * 2)}px sans-serif`
			ctx.textBaseline = "top"
			const pad = 4
			const lines = wrapText(ctx, shape.text || "", Math.max(8, b.w - pad * 2))
			const lineHeight = Math.max(14, 14 + shape.strokeWidth)
			lines.forEach((line, i) => {
				ctx.fillText(line, b.x + pad, b.y + pad + i * lineHeight)
			})
			if (selected || !shape.text) {
				ctx.lineWidth = 1
				ctx.setLineDash([4, 3])
				ctx.strokeRect(b.x, b.y, b.w, b.h)
			}
			break
		}
	}
	if (selected) {
		const b = shapeBounds(shape)
		ctx.setLineDash([4, 3])
		ctx.lineWidth = 1
		ctx.strokeStyle = "#38bdf8"
		ctx.strokeRect(b.x, b.y, b.w, b.h)
		ctx.setLineDash([])
		ctx.fillStyle = "#38bdf8"
		for (const pt of Object.values(handlePoints(b))) {
			ctx.fillRect(pt.x - HANDLE_SIZE / 2, pt.y - HANDLE_SIZE / 2, HANDLE_SIZE, HANDLE_SIZE)
		}
	}
	ctx.restore()
}

export function drawAnnotationScene(
	ctx: CanvasRenderingContext2D,
	image: CanvasImageSource,
	shapes: AnnotateShape[],
	selectedId: string | null,
	editingTextId: string | null = null,
): void {
	ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height)
	ctx.drawImage(image, 0, 0, ctx.canvas.width, ctx.canvas.height)
	for (const shape of shapes) {
		if (shape.type === "text" && shape.id === editingTextId) {
			continue
		}
		drawShape(ctx, shape, shape.id === selectedId)
	}
}

export function loadHtmlImage(src: string): Promise<HTMLImageElement> {
	return new Promise((resolve, reject) => {
		const img = new Image()
		img.onload = () => resolve(img)
		img.onerror = () => reject(new Error("Failed to load screenshot for annotation"))
		img.src = src
	})
}

export async function compositeAnnotation(imageSrc: string, shapes: AnnotateShape[]): Promise<string> {
	const img = await loadHtmlImage(imageSrc)
	const canvas = document.createElement("canvas")
	canvas.width = img.naturalWidth || img.width
	canvas.height = img.naturalHeight || img.height
	const ctx = canvas.getContext("2d")
	if (!ctx) {
		throw new Error("Failed to create annotation canvas")
	}
	drawAnnotationScene(ctx, img, shapes, null)
	return canvas.toDataURL("image/png")
}

export function viewToImage(
	clientX: number,
	clientY: number,
	rect: { left: number; top: number; width: number; height: number },
	imageWidth: number,
	imageHeight: number,
): Point | null {
	if (rect.width <= 0 || rect.height <= 0 || imageWidth <= 0 || imageHeight <= 0) {
		return null
	}
	const scale = Math.min(rect.width / imageWidth, rect.height / imageHeight)
	const displayW = imageWidth * scale
	const displayH = imageHeight * scale
	const offsetX = (rect.width - displayW) / 2
	const offsetY = (rect.height - displayH) / 2
	const x = (clientX - rect.left - offsetX) / scale
	const y = (clientY - rect.top - offsetY) / scale
	if (x < -HIT_SLOP || y < -HIT_SLOP || x > imageWidth + HIT_SLOP || y > imageHeight + HIT_SLOP) {
		return null
	}
	return {
		x: Math.max(0, Math.min(imageWidth, x)),
		y: Math.max(0, Math.min(imageHeight, y)),
	}
}

export function imageToView(
	x: number,
	y: number,
	rect: { left: number; top: number; width: number; height: number },
	imageWidth: number,
	imageHeight: number,
): Point | null {
	if (rect.width <= 0 || rect.height <= 0 || imageWidth <= 0 || imageHeight <= 0) {
		return null
	}
	const scale = Math.min(rect.width / imageWidth, rect.height / imageHeight)
	const displayW = imageWidth * scale
	const displayH = imageHeight * scale
	const offsetX = (rect.width - displayW) / 2
	const offsetY = (rect.height - displayH) / 2
	return {
		x: rect.left + offsetX + x * scale,
		y: rect.top + offsetY + y * scale,
	}
}

export function imageRectToView(
	box: { x: number; y: number; w: number; h: number },
	rect: { width: number; height: number },
	imageWidth: number,
	imageHeight: number,
): { left: number; top: number; width: number; height: number; scale: number } | null {
	if (rect.width <= 0 || rect.height <= 0 || imageWidth <= 0 || imageHeight <= 0) {
		return null
	}
	const scale = Math.min(rect.width / imageWidth, rect.height / imageHeight)
	const displayW = imageWidth * scale
	const displayH = imageHeight * scale
	const offsetX = (rect.width - displayW) / 2
	const offsetY = (rect.height - displayH) / 2
	return {
		left: offsetX + box.x * scale,
		top: offsetY + box.y * scale,
		width: Math.max(1, box.w * scale),
		height: Math.max(1, box.h * scale),
		scale,
	}
}
