// kilocode_change - new file
import { useCallback, useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { ArrowUpRight, Circle, MousePointer2, Pencil, Square, Type, Undo2 } from "lucide-react"

import {
	ANNOTATE_COLORS,
	ANNOTATE_STROKES,
	compositeAnnotation,
	createShapeId,
	drawAnnotationScene,
	hitHandle,
	hitTest,
	imageRectToView,
	loadHtmlImage,
	moveShape,
	normalizeRect,
	resizeShape,
	shapeBounds,
	viewToImage,
	type AnnotateShape,
	type AnnotateTool,
	type Point,
	type ResizeHandle,
} from "./screenshotAnnotate"

interface ScreenshotAnnotateOverlayProps {
	image: string | null
	onClose: () => void
	onAddToChat: (payload: { image: string; prompt: string }) => void
}

type DragState =
	| { kind: "draw"; start: Point; id: string }
	| { kind: "move"; last: Point }
	| { kind: "resize"; handle: ResizeHandle; last: Point }
	| null

const TOOLS: Array<{ id: AnnotateTool; icon: typeof Pencil; labelKey: string }> = [
	{ id: "select", icon: MousePointer2, labelKey: "select" },
	{ id: "pen", icon: Pencil, labelKey: "pen" },
	{ id: "rect", icon: Square, labelKey: "rect" },
	{ id: "ellipse", icon: Circle, labelKey: "ellipse" },
	{ id: "arrow", icon: ArrowUpRight, labelKey: "arrow" },
	{ id: "text", icon: Type, labelKey: "text" },
]

function createDraft(
	tool: AnnotateTool,
	start: Point,
	current: Point,
	color: string,
	strokeWidth: number,
): AnnotateShape | null {
	const id = createShapeId()
	if (tool === "pen") {
		return { id, type: "pen", color, strokeWidth, points: [start, current] }
	}
	if (tool === "rect" || tool === "ellipse" || tool === "text") {
		const b = normalizeRect(start.x, start.y, current.x - start.x, current.y - start.y)
		if (tool === "text") {
			return { id, type: "text", color, strokeWidth, ...b, text: "" }
		}
		return { id, type: tool, color, strokeWidth, ...b }
	}
	if (tool === "arrow") {
		return { id, type: "arrow", color, strokeWidth, x1: start.x, y1: start.y, x2: current.x, y2: current.y }
	}
	return null
}

export function ScreenshotAnnotateOverlay({ image, onClose, onAddToChat }: ScreenshotAnnotateOverlayProps) {
	const { t } = useTranslation("chat")
	const canvasRef = useRef<HTMLCanvasElement>(null)
	const imageRef = useRef<HTMLImageElement | null>(null)
	const textEditorRef = useRef<HTMLTextAreaElement>(null)
	const [tool, setTool] = useState<AnnotateTool>("pen")
	const [color, setColor] = useState<string>(ANNOTATE_COLORS[0])
	const [strokeWidth, setStrokeWidth] = useState<number>(ANNOTATE_STROKES[1])
	const [shapes, setShapes] = useState<AnnotateShape[]>([])
	const [selectedId, setSelectedId] = useState<string | null>(null)
	const [editingTextId, setEditingTextId] = useState<string | null>(null)
	const [prompt, setPrompt] = useState("")
	const [busy, setBusy] = useState(false)
	const dragRef = useRef<DragState>(null)
	const shapesRef = useRef(shapes)
	shapesRef.current = shapes

	const editingShape =
		shapes.find(
			(s): s is Extract<AnnotateShape, { type: "text" }> => s.id === editingTextId && s.type === "text",
		) ?? null
	const canvasEl = canvasRef.current
	const mappedBox =
		editingShape && canvasEl
			? imageRectToView(
					editingShape,
					{
						width: canvasEl.clientWidth || canvasEl.width,
						height: canvasEl.clientHeight || canvasEl.height,
					},
					canvasEl.width,
					canvasEl.height,
				)
			: null
	const editorBox = editingShape
		? (mappedBox ?? {
				left: editingShape.x,
				top: editingShape.y,
				width: Math.max(editingShape.w, 160),
				height: Math.max(editingShape.h, 48),
				scale: 1,
			})
		: null

	const redraw = useCallback(() => {
		const canvas = canvasRef.current
		const img = imageRef.current
		if (!canvas || !img) {
			return
		}
		const ctx = canvas.getContext("2d")
		if (!ctx) {
			return
		}
		drawAnnotationScene(ctx, img, shapesRef.current, selectedId, editingTextId)
	}, [selectedId, editingTextId])

	useEffect(() => {
		if (!image) {
			imageRef.current = null
			return
		}
		let cancelled = false
		void loadHtmlImage(image).then((img) => {
			if (cancelled) {
				return
			}
			imageRef.current = img
			const canvas = canvasRef.current
			if (canvas) {
				canvas.width = img.naturalWidth || img.width
				canvas.height = img.naturalHeight || img.height
			}
			redraw()
		})
		return () => {
			cancelled = true
		}
	}, [image, redraw])

	useEffect(() => {
		redraw()
	}, [shapes, selectedId, editingTextId, redraw])

	useEffect(() => {
		if (!editingTextId) {
			return
		}
		const el = textEditorRef.current
		if (!el) {
			return
		}
		el.focus()
		const len = el.value.length
		el.setSelectionRange(len, len)
	}, [editingTextId, editorBox?.left, editorBox?.top])

	useEffect(() => {
		if (!image) {
			return
		}
		const onKey = (event: KeyboardEvent) => {
			if (event.key === "Escape") {
				if (editingTextId) {
					setEditingTextId(null)
					return
				}
				onClose()
			}
			if (
				(event.key === "Delete" || event.key === "Backspace") &&
				selectedId &&
				!(event.target instanceof HTMLTextAreaElement) &&
				!(event.target instanceof HTMLInputElement)
			) {
				setShapes((prev) => prev.filter((s) => s.id !== selectedId))
				setSelectedId(null)
				setEditingTextId(null)
			}
			if ((event.ctrlKey || event.metaKey) && event.key === "z") {
				event.preventDefault()
				setShapes((prev) => prev.slice(0, -1))
				setSelectedId(null)
			}
		}
		window.addEventListener("keydown", onKey)
		return () => window.removeEventListener("keydown", onKey)
	}, [editingTextId, image, onClose, selectedId])

	const pointFromEvent = (event: React.PointerEvent<HTMLCanvasElement>): Point | null => {
		const canvas = canvasRef.current
		if (!canvas) {
			return null
		}
		const rect = canvas.getBoundingClientRect()
		const width = canvas.width || canvas.clientWidth || rect.width
		const height = canvas.height || canvas.clientHeight || rect.height
		if (width <= 0 || height <= 0) {
			return null
		}
		return viewToImage(event.clientX, event.clientY, rect, width, height)
	}

	const onPointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
		const p = pointFromEvent(event)
		if (!p) {
			return
		}
		event.currentTarget.setPointerCapture(event.pointerId)
		if (tool === "select") {
			const current = [...shapes].reverse()
			const hit = current.find((s) => hitTest(s, p))
			if (!hit) {
				setSelectedId(null)
				setEditingTextId(null)
				dragRef.current = null
				return
			}
			setSelectedId(hit.id)
			const handle = hitHandle(shapeBounds(hit), p)
			if (!handle && hit.type === "text") {
				setEditingTextId(hit.id)
				return
			}
			setEditingTextId(null)
			dragRef.current = handle ? { kind: "resize", handle, last: p } : { kind: "move", last: p }
			return
		}
		setEditingTextId(null)
		const draft = createDraft(tool, p, p, color, strokeWidth)
		if (!draft) {
			return
		}
		setShapes((prev) => {
			const next = [...prev, draft]
			shapesRef.current = next
			return next
		})
		setSelectedId(draft.id)
		dragRef.current = { kind: "draw", start: p, id: draft.id }
	}

	const onPointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
		const drag = dragRef.current
		const p = pointFromEvent(event)
		if (!drag || !p) {
			return
		}
		setShapes((prev) => {
			if (prev.length === 0) {
				return prev
			}
			let nextShapes = prev
			if (drag.kind === "draw") {
				const current = prev[prev.length - 1]
				if (current.type === "pen") {
					nextShapes = [...prev.slice(0, -1), { ...current, points: [...current.points, p] }]
				} else {
					const next = createDraft(
						current.type === "text" ? "text" : current.type,
						drag.start,
						p,
						current.color,
						current.strokeWidth,
					)
					nextShapes = next
						? [
								...prev.slice(0, -1),
								{
									...next,
									id: current.id,
									...(current.type === "text" ? { text: current.text } : {}),
								} as AnnotateShape,
							]
						: prev
				}
			} else {
				const idx = prev.findIndex((s) => s.id === selectedId)
				if (idx < 0) {
					return prev
				}
				const target = prev[idx]
				if (drag.kind === "move") {
					const moved = moveShape(target, p.x - drag.last.x, p.y - drag.last.y)
					dragRef.current = { kind: "move", last: p }
					nextShapes = prev.map((s, i) => (i === idx ? moved : s))
				} else {
					const resized = resizeShape(target, drag.handle, p.x - drag.last.x, p.y - drag.last.y)
					dragRef.current = { kind: "resize", handle: drag.handle, last: p }
					nextShapes = prev.map((s, i) => (i === idx ? resized : s))
				}
			}
			shapesRef.current = nextShapes
			return nextShapes
		})
	}

	const onPointerUp = () => {
		const drag = dragRef.current
		dragRef.current = null
		if (drag?.kind !== "draw") {
			return
		}
		const last = shapesRef.current.find((s) => s.id === drag.id) ?? shapesRef.current[shapesRef.current.length - 1]
		if (last?.type !== "text" && tool !== "text") {
			return
		}
		const textId = last?.type === "text" ? last.id : drag.id
		const MIN_TEXT_W = 160
		const MIN_TEXT_H = 48
		if (last?.type === "text" && (last.w < MIN_TEXT_W || last.h < MIN_TEXT_H)) {
			const grown = { ...last, w: Math.max(last.w, MIN_TEXT_W), h: Math.max(last.h, MIN_TEXT_H) }
			setShapes((prev) => {
				const next = prev.map((s) => (s.id === last.id ? grown : s))
				shapesRef.current = next
				return next
			})
		}
		setSelectedId(textId)
		setEditingTextId(textId)
	}

	const updateEditingText = (text: string) => {
		if (!editingTextId) {
			return
		}
		setShapes((prev) => prev.map((s) => (s.id === editingTextId && s.type === "text" ? { ...s, text } : s)))
	}

	const handleAddToChat = async () => {
		if (!image || busy) {
			return
		}
		setBusy(true)
		try {
			const composed = await compositeAnnotation(image, shapes)
			onAddToChat({ image: composed, prompt: prompt.trim() })
		} finally {
			setBusy(false)
		}
	}

	if (!image) {
		return null
	}

	return (
		<div
			className="fixed inset-0 z-[100] flex flex-col bg-black/80 text-vscode-foreground"
			data-testid="screenshot-annotate-overlay"
			role="dialog"
			aria-modal="true">
			<div className="flex items-center gap-2 px-3 py-2 bg-vscode-editor-background border-b border-vscode-widget-border">
				{TOOLS.map(({ id, icon: Icon, labelKey }) => (
					<button
						key={id}
						type="button"
						title={t(`screenshotAnnotate.tools.${labelKey}`)}
						aria-label={t(`screenshotAnnotate.tools.${labelKey}`)}
						data-testid={`screenshot-tool-${id}`}
						className={`p-1.5 rounded ${tool === id ? "bg-vscode-button-background text-vscode-button-foreground" : "hover:bg-vscode-toolbar-hoverBackground"}`}
						onClick={() => setTool(id)}>
						<Icon className="w-4 h-4" />
					</button>
				))}
				<div className="w-px h-5 bg-vscode-widget-border mx-1" />
				{ANNOTATE_COLORS.map((c) => (
					<button
						key={c}
						type="button"
						aria-label={c}
						className={`w-4 h-4 rounded-full border ${color === c ? "border-white scale-110" : "border-transparent"}`}
						style={{ backgroundColor: c }}
						onClick={() => setColor(c)}
					/>
				))}
				<div className="w-px h-5 bg-vscode-widget-border mx-1" />
				{ANNOTATE_STROKES.map((w) => (
					<button
						key={w}
						type="button"
						className={`px-1.5 text-xs rounded ${strokeWidth === w ? "bg-vscode-button-background text-vscode-button-foreground" : "hover:bg-vscode-toolbar-hoverBackground"}`}
						onClick={() => setStrokeWidth(w)}>
						{w}
					</button>
				))}
				<button
					type="button"
					title={t("screenshotAnnotate.undo")}
					aria-label={t("screenshotAnnotate.undo")}
					className="p-1.5 rounded hover:bg-vscode-toolbar-hoverBackground ml-1"
					onClick={() => {
						setShapes((prev) => prev.slice(0, -1))
						setSelectedId(null)
						setEditingTextId(null)
					}}>
					<Undo2 className="w-4 h-4" />
				</button>
				<div className="flex-1" />
				<button
					type="button"
					className="px-2 py-1 text-sm rounded hover:bg-vscode-toolbar-hoverBackground"
					onClick={onClose}
					data-testid="screenshot-annotate-cancel">
					{t("screenshotAnnotate.cancel")}
				</button>
			</div>
			<div className="flex-1 min-h-0 flex items-center justify-center p-3">
				<div className="relative inline-block max-w-full max-h-full">
					<canvas
						ref={canvasRef}
						className="block max-w-full max-h-full cursor-crosshair bg-black"
						data-testid="screenshot-annotate-canvas"
						onPointerDown={onPointerDown}
						onPointerMove={onPointerMove}
						onPointerUp={onPointerUp}
						onPointerCancel={onPointerUp}
					/>
					{editingShape && editorBox && (
						<textarea
							ref={textEditorRef}
							data-testid="screenshot-annotate-text-input"
							className="absolute z-10 m-0 resize-none overflow-auto box-border bg-transparent outline-none border border-dashed border-white/80"
							style={{
								left: editorBox.left,
								top: editorBox.top,
								width: editorBox.width,
								height: editorBox.height,
								color: editingShape.color,
								fontSize: Math.max(10, 18 * editorBox.scale),
								lineHeight: 1.2,
								padding: 4 * editorBox.scale,
								fontFamily: "sans-serif",
							}}
							value={editingShape.text}
							placeholder={t("screenshotAnnotate.textPlaceholder")}
							onPointerDown={(event) => event.stopPropagation()}
							onChange={(event) => updateEditingText(event.target.value)}
							onKeyDown={(event) => {
								if (event.key === "Escape") {
									event.stopPropagation()
									setEditingTextId(null)
								}
							}}
						/>
					)}
				</div>
			</div>
			<div className="flex gap-2 p-3 bg-vscode-editor-background border-t border-vscode-widget-border">
				<textarea
					className="flex-1 min-h-[64px] resize-y px-2 py-1 bg-vscode-input-background text-vscode-input-foreground border border-vscode-input-border rounded"
					data-testid="screenshot-annotate-prompt"
					placeholder={t("screenshotAnnotate.promptPlaceholder")}
					value={prompt}
					onChange={(event) => setPrompt(event.target.value)}
				/>
				<button
					type="button"
					className="px-3 py-1 self-end rounded bg-vscode-button-background text-vscode-button-foreground disabled:opacity-50"
					data-testid="screenshot-annotate-add"
					disabled={busy}
					onClick={() => void handleAddToChat()}>
					{t("screenshotAnnotate.addToChat")}
				</button>
			</div>
		</div>
	)
}

export default ScreenshotAnnotateOverlay
