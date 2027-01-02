import { render, screen, act } from "@/utils/test-utils"

import {
	type ProviderSettings,
	type ExperimentId,
	type ExtensionState,
	openRouterDefaultModelId, // kilocode_change
	DEFAULT_CHECKPOINT_TIMEOUT_SECONDS,
} from "@roo-code/types"

import { ExtensionStateContextProvider, useExtensionState, mergeExtensionState } from "../ExtensionStateContext"

const TestComponent = () => {
	const {
		allowedCommands,
		setAllowedCommands,
		soundEnabled,
		showRooIgnoredFiles,
		setShowRooIgnoredFiles,
		autoApprovalEnabled,
		alwaysAllowReadOnly,
		alwaysAllowWrite,
		clineMessages,
		transcriptLength,
		transcriptHasNextPage,
	} = useExtensionState()
	return (
		<div>
			<div data-testid="allowed-commands">{JSON.stringify(allowedCommands)}</div>
			<div data-testid="sound-enabled">{JSON.stringify(soundEnabled)}</div>
			<div data-testid="show-rooignored-files">{JSON.stringify(showRooIgnoredFiles)}</div>
			<div data-testid="auto-approval-enabled">{JSON.stringify(autoApprovalEnabled)}</div>
			<div data-testid="always-allow-read-only">{JSON.stringify(alwaysAllowReadOnly)}</div>
			<div data-testid="always-allow-write">{JSON.stringify(alwaysAllowWrite)}</div>
			<div data-testid="cline-messages">{JSON.stringify(clineMessages)}</div>
			<div data-testid="transcript-length">{JSON.stringify(transcriptLength)}</div>
			<div data-testid="transcript-has-next">{JSON.stringify(transcriptHasNextPage)}</div>
			<button data-testid="update-button" onClick={() => setAllowedCommands(["npm install", "git status"])}>
				Update Commands
			</button>
			<button data-testid="toggle-rooignore-button" onClick={() => setShowRooIgnoredFiles(!showRooIgnoredFiles)}>
				Update Commands
			</button>
		</div>
	)
}

const ApiConfigTestComponent = () => {
	const { apiConfiguration, setApiConfiguration } = useExtensionState()

	return (
		<div>
			<div data-testid="api-configuration">{JSON.stringify(apiConfiguration)}</div>
			<button
				data-testid="update-api-config-button"
				onClick={() => setApiConfiguration({ apiModelId: "new-model", apiProvider: "anthropic" })}>
				Update API Config
			</button>
			<button data-testid="partial-update-button" onClick={() => setApiConfiguration({ modelTemperature: 0.7 })}>
				Partial Update
			</button>
		</div>
	)
}

describe("ExtensionStateContext", () => {
	it("initializes with empty allowedCommands array", () => {
		render(
			<ExtensionStateContextProvider>
				<TestComponent />
			</ExtensionStateContextProvider>,
		)

		expect(JSON.parse(screen.getByTestId("allowed-commands").textContent!)).toEqual([])
	})

	it("initializes with soundEnabled set to false", () => {
		render(
			<ExtensionStateContextProvider>
				<TestComponent />
			</ExtensionStateContextProvider>,
		)

		expect(JSON.parse(screen.getByTestId("sound-enabled").textContent!)).toBe(false)
	})

	it("initializes with showRooIgnoredFiles set to true", () => {
		render(
			<ExtensionStateContextProvider>
				<TestComponent />
			</ExtensionStateContextProvider>,
		)

		expect(JSON.parse(screen.getByTestId("show-rooignored-files").textContent!)).toBe(true)
	})

	it("initializes with autoApprovalEnabled set to true", () => {
		render(
			<ExtensionStateContextProvider>
				<TestComponent />
			</ExtensionStateContextProvider>,
		)

		expect(JSON.parse(screen.getByTestId("auto-approval-enabled").textContent!)).toBe(true)
	})

	it("initializes with alwaysAllowReadOnly set to true", () => {
		render(
			<ExtensionStateContextProvider>
				<TestComponent />
			</ExtensionStateContextProvider>,
		)

		expect(JSON.parse(screen.getByTestId("always-allow-read-only").textContent!)).toBe(true)
	})

	it("initializes with alwaysAllowWrite set to true", () => {
		render(
			<ExtensionStateContextProvider>
				<TestComponent />
			</ExtensionStateContextProvider>,
		)

		expect(JSON.parse(screen.getByTestId("always-allow-write").textContent!)).toBe(true)
	})

	it("updates showRooIgnoredFiles through setShowRooIgnoredFiles", () => {
		render(
			<ExtensionStateContextProvider>
				<TestComponent />
			</ExtensionStateContextProvider>,
		)

		act(() => {
			screen.getByTestId("toggle-rooignore-button").click()
		})

		expect(JSON.parse(screen.getByTestId("show-rooignored-files").textContent!)).toBe(false)
	})

	it("updates allowedCommands through setAllowedCommands", () => {
		render(
			<ExtensionStateContextProvider>
				<TestComponent />
			</ExtensionStateContextProvider>,
		)

		act(() => {
			screen.getByTestId("update-button").click()
		})

		expect(JSON.parse(screen.getByTestId("allowed-commands").textContent!)).toEqual(["npm install", "git status"])
	})

	it("throws error when used outside provider", () => {
		// Suppress console.error for this test since we expect an error
		const consoleSpy = vi.spyOn(console, "error")
		consoleSpy.mockImplementation(() => {})

		expect(() => {
			render(<TestComponent />)
		}).toThrow("useExtensionState must be used within an ExtensionStateContextProvider")

		consoleSpy.mockRestore()
	})

	it("updates apiConfiguration through setApiConfiguration", () => {
		render(
			<ExtensionStateContextProvider>
				<ApiConfigTestComponent />
			</ExtensionStateContextProvider>,
		)

		const initialContent = screen.getByTestId("api-configuration").textContent!
		expect(initialContent).toBeDefined()

		act(() => {
			screen.getByTestId("update-api-config-button").click()
		})

		const updatedContent = screen.getByTestId("api-configuration").textContent!
		const updatedConfig = JSON.parse(updatedContent || "{}")

		expect(updatedConfig).toEqual(
			expect.objectContaining({
				apiModelId: "new-model",
				apiProvider: "anthropic",
			}),
		)
	})

	it("correctly merges partial updates to apiConfiguration", () => {
		render(
			<ExtensionStateContextProvider>
				<ApiConfigTestComponent />
			</ExtensionStateContextProvider>,
		)

		// First set the initial configuration
		act(() => {
			screen.getByTestId("update-api-config-button").click()
		})

		// Verify initial update
		const initialContent = screen.getByTestId("api-configuration").textContent!
		const initialConfig = JSON.parse(initialContent || "{}")
		expect(initialConfig).toEqual(
			expect.objectContaining({
				apiModelId: "new-model",
				apiProvider: "anthropic",
			}),
		)

		// Now perform a partial update
		act(() => {
			screen.getByTestId("partial-update-button").click()
		})

		// Verify that the partial update was merged with the existing configuration
		const updatedContent = screen.getByTestId("api-configuration").textContent!
		const updatedConfig = JSON.parse(updatedContent || "{}")
		expect(updatedConfig).toEqual(
			expect.objectContaining({
				apiModelId: "new-model", // Should retain this from previous update
				apiProvider: "anthropic", // Should retain this from previous update
				modelTemperature: 0.7, // Should add this from partial update
			}),
		)
	})

	it("keeps the transcript when an incremental state post omits clineMessages", () => {
		render(
			<ExtensionStateContextProvider>
				<TestComponent />
			</ExtensionStateContextProvider>,
		)

		act(() => {
			window.dispatchEvent(
				new MessageEvent("message", {
					data: {
						type: "state",
						state: {
							apiConfiguration: { apiProvider: "anthropic" },
							clineMessages: [{ ts: 1, type: "say", say: "text", text: "keep-me" }],
						},
					},
				}),
			)
		})

		expect(JSON.parse(screen.getByTestId("cline-messages").textContent!)).toEqual([
			{ ts: 1, type: "say", say: "text", text: "keep-me" },
		])

		act(() => {
			window.dispatchEvent(
				new MessageEvent("message", {
					data: {
						type: "state",
						state: {
							apiConfiguration: { apiProvider: "anthropic" },
							soundEnabled: true,
						},
					},
				}),
			)
		})

		expect(JSON.parse(screen.getByTestId("cline-messages").textContent!)).toEqual([
			{ ts: 1, type: "say", say: "text", text: "keep-me" },
		])
		expect(JSON.parse(screen.getByTestId("sound-enabled").textContent!)).toBe(true)
	})

	it("keeps scanned htmlApps when an incremental state post sends an empty list", () => {
		const scanned = [
			{
				path: "/media/kurz/aleber/RSI/self-wake-test.html",
				name: "self-wake-test.html",
				folderPath: "/media/kurz/aleber/RSI",
			},
		]
		const previous = {
			apiConfiguration: { apiProvider: "anthropic" } as ProviderSettings,
			htmlApps: scanned,
		} as unknown as ExtensionState
		const merged = mergeExtensionState(previous, {
			apiConfiguration: { apiProvider: "anthropic" },
			htmlApps: [],
		} as unknown as ExtensionState)
		expect(merged.htmlApps).toEqual(scanned)
	})

	it("drops the previous transcript when task identity changes without clineMessages", () => {
		render(
			<ExtensionStateContextProvider>
				<TestComponent />
			</ExtensionStateContextProvider>,
		)

		act(() => {
			window.dispatchEvent(
				new MessageEvent("message", {
					data: {
						type: "state",
						state: {
							apiConfiguration: { apiProvider: "anthropic" },
							transcriptPageTaskId: "task-a",
							transcriptPageInstanceId: "inst-a",
							clineMessages: [{ ts: 1, type: "say", say: "text", text: "live-command" }],
						},
					},
				}),
			)
		})

		expect(JSON.parse(screen.getByTestId("cline-messages").textContent!)).toEqual([
			{ ts: 1, type: "say", say: "text", text: "live-command" },
		])

		act(() => {
			window.dispatchEvent(
				new MessageEvent("message", {
					data: {
						type: "state",
						state: {
							apiConfiguration: { apiProvider: "anthropic" },
							transcriptPageTaskId: "task-b",
							transcriptPageInstanceId: "inst-b",
							isActivelyRunning: false,
						},
					},
				}),
			)
		})

		expect(JSON.parse(screen.getByTestId("cline-messages").textContent!)).toEqual([])
	})

	it("keeps the transcript when the same chat recycles with a new instanceId", () => {
		render(
			<ExtensionStateContextProvider>
				<TestComponent />
			</ExtensionStateContextProvider>,
		)

		act(() => {
			window.dispatchEvent(
				new MessageEvent("message", {
					data: {
						type: "state",
						state: {
							apiConfiguration: { apiProvider: "anthropic" },
							transcriptPageTaskId: "task-a",
							transcriptPageInstanceId: "inst-a",
							clineMessages: [{ ts: 1, type: "say", say: "text", text: "live-command" }],
						},
					},
				}),
			)
		})

		act(() => {
			window.dispatchEvent(
				new MessageEvent("message", {
					data: {
						type: "state",
						state: {
							apiConfiguration: { apiProvider: "anthropic" },
							transcriptPageTaskId: "task-a",
							transcriptPageInstanceId: "inst-recycled",
							isActivelyRunning: false,
						},
					},
				}),
			)
		})

		expect(JSON.parse(screen.getByTestId("cline-messages").textContent!)).toEqual([
			{ ts: 1, type: "say", say: "text", text: "live-command" },
		])
	})

	it("drops leftover taskMessage when currentTaskItem identity changes", () => {
		const prevState = {
			version: "",
			clineMessages: [{ ts: 1, type: "say", say: "task", text: "previous prompt" }],
			taskMessage: { ts: 1, type: "say", say: "task", text: "previous prompt" },
			currentTaskItem: { id: "task-old", number: 1, ts: 1, task: "previous prompt" },
			apiConfiguration: { providerId: "openrouter" },
			experiments: {},
			customModePrompts: {},
			customSupportPrompts: {},
		} as unknown as ExtensionState
		const newState = {
			version: "",
			currentTaskItem: { id: "task-new", number: 2, ts: 2, task: "uni-research prompt" },
			apiConfiguration: { providerId: "openrouter" },
			experiments: {},
			customModePrompts: {},
			customSupportPrompts: {},
		} as unknown as ExtensionState

		const result = mergeExtensionState(prevState, newState)
		expect(result.taskMessage).toBeUndefined()
		expect(result.currentTaskItem).toMatchObject({ id: "task-new" })
	})

	it("replaces the transcript when the host posts an empty clineMessages array", () => {
		render(
			<ExtensionStateContextProvider>
				<TestComponent />
			</ExtensionStateContextProvider>,
		)

		act(() => {
			window.dispatchEvent(
				new MessageEvent("message", {
					data: {
						type: "state",
						state: {
							apiConfiguration: { apiProvider: "anthropic" },
							clineMessages: [{ ts: 1, type: "say", say: "text", text: "keep-me" }],
						},
					},
				}),
			)
		})

		act(() => {
			window.dispatchEvent(
				new MessageEvent("message", {
					data: {
						type: "state",
						state: {
							apiConfiguration: { apiProvider: "anthropic" },
							clineMessages: [],
						},
					},
				}),
			)
		})

		expect(JSON.parse(screen.getByTestId("cline-messages").textContent!)).toEqual([])
	})

	it("keeps the transcript when cancel posts an empty page for the same chat", () => {
		render(
			<ExtensionStateContextProvider>
				<TestComponent />
			</ExtensionStateContextProvider>,
		)

		act(() => {
			window.dispatchEvent(
				new MessageEvent("message", {
					data: {
						type: "state",
						state: {
							apiConfiguration: { apiProvider: "anthropic" },
							currentTaskItem: { id: "task-a", number: 1, ts: 1, task: "live prompt" },
							transcriptPageTaskId: "task-a",
							transcriptPageInstanceId: "inst-a",
							transcriptLength: 2,
							userMessageRail: [{ ts: 1, index: 0, preview: "live prompt" }],
							clineMessages: [
								{ ts: 1, type: "say", say: "task", text: "live prompt" },
								{ ts: 2, type: "say", say: "text", text: "keep-me" },
							],
						},
					},
				}),
			)
		})

		act(() => {
			window.dispatchEvent(
				new MessageEvent("message", {
					data: {
						type: "state",
						state: {
							apiConfiguration: { apiProvider: "anthropic" },
							transcriptPageTaskId: "task-a",
							transcriptPageInstanceId: "inst-a",
							transcriptLength: 0,
							userMessageRail: [],
							clineMessages: [],
						},
					},
				}),
			)
		})

		expect(JSON.parse(screen.getByTestId("cline-messages").textContent!)).toEqual([
			{ ts: 1, type: "say", say: "task", text: "live prompt" },
			{ ts: 2, type: "say", say: "text", text: "keep-me" },
		])
		expect(JSON.parse(screen.getByTestId("transcript-length").textContent!)).toBe(2)
	})

	it("keeps the previous transcript when an incremental switch omits clineMessages", () => {
		render(
			<ExtensionStateContextProvider>
				<TestComponent />
			</ExtensionStateContextProvider>,
		)

		act(() => {
			window.dispatchEvent(
				new MessageEvent("message", {
					data: {
						type: "state",
						state: {
							apiConfiguration: { apiProvider: "anthropic" },
							currentTaskItem: { id: "task-a", number: 1, ts: 1, task: "first chat" },
							transcriptPageTaskId: "task-a",
							transcriptPageInstanceId: "inst-a",
							transcriptLength: 1,
							clineMessages: [{ ts: 1, type: "say", say: "text", text: "keep-until-full-page" }],
						},
					},
				}),
			)
		})

		act(() => {
			window.dispatchEvent(
				new MessageEvent("message", {
					data: {
						type: "state",
						state: {
							apiConfiguration: { apiProvider: "anthropic" },
							currentTaskItem: { id: "task-b", number: 2, ts: 2, task: "second chat" },
						},
					},
				}),
			)
		})

		expect(JSON.parse(screen.getByTestId("cline-messages").textContent!)).toEqual([
			{ ts: 1, type: "say", say: "text", text: "keep-until-full-page" },
		])
	})

	it("re-strips images when messageUpdated replaces an older row in place", () => {
		render(
			<ExtensionStateContextProvider>
				<TestComponent />
			</ExtensionStateContextProvider>,
		)

		const images = ["data:image/png;base64," + "A".repeat(64)]
		const rows = Array.from({ length: 30 }, (_, i) => ({
			ts: 50_000 + i,
			type: "say" as const,
			say: "text" as const,
			text: `img-${i}`,
			images,
		}))

		act(() => {
			window.dispatchEvent(
				new MessageEvent("message", {
					data: {
						type: "state",
						state: {
							apiConfiguration: { apiProvider: "anthropic" },
							clineMessages: rows,
						},
					},
				}),
			)
		})

		const afterState = JSON.parse(screen.getByTestId("cline-messages").textContent!) as Array<{
			ts: number
			webviewImagesStripped?: boolean
			images?: unknown
		}>
		const stripped = afterState.filter((message) => message.webviewImagesStripped === true)
		expect(stripped.length).toBeGreaterThan(0)
		const targetTs = stripped[0]!.ts

		act(() => {
			window.dispatchEvent(
				new MessageEvent("message", {
					data: {
						type: "messageUpdated",
						clineMessage: {
							ts: targetTs,
							type: "say",
							say: "text",
							text: "updated-old-image-row",
							images,
						},
					},
				}),
			)
		})

		const afterUpdate = JSON.parse(screen.getByTestId("cline-messages").textContent!) as Array<{
			ts: number
			text?: string
			webviewImagesStripped?: boolean
			images?: unknown
		}>
		const row = afterUpdate.find((message) => message.ts === targetTs)
		expect(row?.text).toBe("updated-old-image-row")
		expect(row?.images).toBeUndefined()
		expect(row?.webviewImagesStripped).toBe(true)
		expect(afterUpdate.filter((message) => message.images !== undefined).length).toBeLessThanOrEqual(24)
	})

	it("keeps resident images when messageUpdated omits an unchanged blob", () => {
		render(
			<ExtensionStateContextProvider>
				<TestComponent />
			</ExtensionStateContextProvider>,
		)

		const images = ["data:image/png;base64," + "A".repeat(64)]
		act(() => {
			window.dispatchEvent(
				new MessageEvent("message", {
					data: {
						type: "state",
						state: {
							apiConfiguration: { apiProvider: "anthropic" },
							clineMessages: [
								{
									ts: 1,
									type: "say",
									say: "user_feedback",
									text: "look",
									images,
								},
							],
						},
					},
				}),
			)
		})

		act(() => {
			window.dispatchEvent(
				new MessageEvent("message", {
					data: {
						type: "messageUpdated",
						clineMessage: {
							ts: 1,
							type: "say",
							say: "user_feedback",
							text: "look-updated",
							webviewImagesOmitted: true,
						},
					},
				}),
			)
		})

		const afterUpdate = JSON.parse(screen.getByTestId("cline-messages").textContent!) as Array<{
			ts: number
			text?: string
			images?: unknown
			webviewImagesOmitted?: boolean
		}>
		expect(afterUpdate).toHaveLength(1)
		expect(afterUpdate[0]?.text).toBe("look-updated")
		expect(afterUpdate[0]?.images).toEqual(images)
		expect(afterUpdate[0]?.webviewImagesOmitted).toBeUndefined()
	})

	it("re-projects the resident transcript on compactRenderer without omitting the middle", () => {
		render(
			<ExtensionStateContextProvider>
				<TestComponent />
			</ExtensionStateContextProvider>,
		)

		const rows = Array.from({ length: 80 }, (_, index) => ({
			ts: index + 1,
			type: "say",
			say: "text",
			text: `row-${index + 1}`,
		}))

		act(() => {
			window.dispatchEvent(
				new MessageEvent("message", {
					data: {
						type: "state",
						state: {
							apiConfiguration: { apiProvider: "anthropic" },
							clineMessages: rows,
						},
					},
				}),
			)
		})

		act(() => {
			window.dispatchEvent(new MessageEvent("message", { data: { type: "compactRenderer" } }))
		})

		expect(JSON.parse(screen.getByTestId("cline-messages").textContent!)).toEqual(rows)
	})

	it("fallback state with omittedHint keeps the continuous list instead of folding the middle", () => {
		render(
			<ExtensionStateContextProvider>
				<TestComponent />
			</ExtensionStateContextProvider>,
		)

		const rows = Array.from({ length: 80 }, (_, index) => ({
			ts: index + 1,
			type: "say",
			say: "text",
			text: `row-${index + 1}`,
		}))

		act(() => {
			window.dispatchEvent(
				new MessageEvent("message", {
					data: {
						type: "state",
						state: {
							apiConfiguration: { apiProvider: "anthropic" },
							clineMessages: rows,
							clineMessagesTombstoned: 19,
							transcriptLength: 99,
						},
					},
				}),
			)
		})

		const after = JSON.parse(screen.getByTestId("cline-messages").textContent!) as Array<{
			ts: number
			text?: string
		}>
		expect(after).toHaveLength(80)
		expect(after.map((row) => row.ts)).toEqual(rows.map((row) => row.ts))
		expect(after.some((row) => row.ts === 2)).toBe(true)
		expect(JSON.parse(screen.getByTestId("transcript-length").textContent!)).toBe(99)
	})

	it("compactRenderer keeps a scrolled-up page and only strips older images", () => {
		render(
			<ExtensionStateContextProvider>
				<TestComponent />
			</ExtensionStateContextProvider>,
		)

		const historical = Array.from({ length: 8 }, (_, index) => ({
			ts: 10 + index,
			type: "say",
			say: "text",
			text: `hist-${10 + index}`,
			images: ["data:image/png;base64," + "A".repeat(64)],
		}))

		act(() => {
			window.dispatchEvent(
				new MessageEvent("message", {
					data: {
						type: "state",
						state: {
							apiConfiguration: { apiProvider: "anthropic" },
							transcriptPageTaskId: "task-a",
							transcriptPageInstanceId: "inst-1",
							transcriptPageStartIndex: 10,
							transcriptPageHasPrevious: true,
							transcriptPageHasNext: true,
							clineMessages: historical,
							transcriptLength: 90,
						},
					},
				}),
			)
		})

		act(() => {
			window.dispatchEvent(new MessageEvent("message", { data: { type: "compactRenderer" } }))
		})

		const after = JSON.parse(screen.getByTestId("cline-messages").textContent!) as Array<{
			ts: number
			text?: string
			images?: unknown
			webviewImagesStripped?: boolean
		}>
		expect(after.map((row) => row.ts)).toEqual(historical.map((row) => row.ts))
		expect(after.every((row) => row.text?.startsWith("hist-"))).toBe(true)
		expect(after.filter((row) => row.images !== undefined).length).toBeLessThanOrEqual(4)
		expect(after.some((row) => row.webviewImagesStripped === true)).toBe(true)
	})

	it("does not mix live tail updates into a historical page and still advances the global length", () => {
		render(
			<ExtensionStateContextProvider>
				<TestComponent />
			</ExtensionStateContextProvider>,
		)

		act(() => {
			window.dispatchEvent(
				new MessageEvent("message", {
					data: {
						type: "state",
						state: {
							apiConfiguration: { apiProvider: "anthropic" },
							transcriptPageTaskId: "task-a",
							transcriptPageInstanceId: "inst-1",
							transcriptPageStartIndex: 20,
							transcriptPageHasPrevious: true,
							transcriptPageHasNext: true,
							clineMessages: [
								{ ts: 20, type: "say", say: "text", text: "hist-20" },
								{ ts: 21, type: "say", say: "text", text: "hist-21" },
								{ ts: 22, type: "say", say: "text", text: "hist-22" },
								{ ts: 23, type: "say", say: "text", text: "hist-23" },
							],
							transcriptLength: 24,
						},
					},
				}),
			)
		})

		expect(JSON.parse(screen.getByTestId("transcript-length").textContent!)).toBe(24)
		expect(JSON.parse(screen.getByTestId("transcript-has-next").textContent!)).toBe(true)

		act(() => {
			window.dispatchEvent(
				new MessageEvent("message", {
					data: {
						type: "messageUpdated",
						clineMessage: { ts: 24, type: "say", say: "text", text: "live-24" },
					},
				}),
			)
			window.dispatchEvent(
				new MessageEvent("message", {
					data: {
						type: "messageUpdated",
						clineMessage: { ts: 25, type: "say", say: "text", text: "live-25" },
					},
				}),
			)
		})

		const after = JSON.parse(screen.getByTestId("cline-messages").textContent!) as Array<{
			ts: number
			text?: string
		}>
		expect(after.map((row) => row.ts)).toEqual([20, 21, 22, 23])
		expect(after.some((row) => row.ts === 24 || row.ts === 25)).toBe(false)
		expect(JSON.parse(screen.getByTestId("transcript-length").textContent!)).toBe(26)
		expect(JSON.parse(screen.getByTestId("transcript-has-next").textContent!)).toBe(true)

		act(() => {
			window.dispatchEvent(
				new MessageEvent("message", {
					data: {
						type: "messageUpdated",
						clineMessage: { ts: 25, type: "say", say: "text", text: "live-25-partial", partial: true },
					},
				}),
			)
		})
		expect(JSON.parse(screen.getByTestId("cline-messages").textContent!)).toEqual(
			expect.arrayContaining([expect.objectContaining({ ts: 23 })]),
		)
		expect(JSON.parse(screen.getByTestId("transcript-length").textContent!)).toBe(26)
	})

	it("appends live tail updates into the resident window and keeps the global index contiguous", () => {
		render(
			<ExtensionStateContextProvider>
				<TestComponent />
			</ExtensionStateContextProvider>,
		)

		act(() => {
			window.dispatchEvent(
				new MessageEvent("message", {
					data: {
						type: "state",
						state: {
							apiConfiguration: { apiProvider: "anthropic" },
							transcriptPageTaskId: "task-a",
							transcriptPageInstanceId: "inst-1",
							transcriptPageStartIndex: 20,
							transcriptPageHasPrevious: true,
							transcriptPageHasNext: false,
							clineMessages: [
								{ ts: 20, type: "say", say: "text", text: "live-20" },
								{ ts: 21, type: "say", say: "text", text: "live-21" },
								{ ts: 22, type: "say", say: "text", text: "live-22" },
								{ ts: 23, type: "say", say: "text", text: "live-23" },
							],
							transcriptLength: 24,
						},
					},
				}),
			)
		})

		act(() => {
			window.dispatchEvent(
				new MessageEvent("message", {
					data: {
						type: "messageUpdated",
						clineMessage: { ts: 24, type: "say", say: "text", text: "live-24" },
					},
				}),
			)
			window.dispatchEvent(
				new MessageEvent("message", {
					data: {
						type: "messageUpdated",
						clineMessage: { ts: 25, type: "say", say: "text", text: "live-25" },
					},
				}),
			)
		})

		const after = JSON.parse(screen.getByTestId("cline-messages").textContent!) as Array<{ ts: number }>
		expect(after.map((row) => row.ts)).toEqual([20, 21, 22, 23, 24, 25])
		expect(JSON.parse(screen.getByTestId("transcript-length").textContent!)).toBe(26)
		expect(JSON.parse(screen.getByTestId("transcript-has-next").textContent!)).toBe(false)
	})
})

describe("mergeExtensionState", () => {
	it("should correctly merge extension states", () => {
		const baseState: ExtensionState = {
			version: "",
			mcpEnabled: false,
			enableMcpServerCreation: false,
			clineMessages: [],
			taskHistoryFullLength: 0, // kilocode_change
			taskHistoryVersion: 0, // kilocode_change
			shouldShowAnnouncement: false,
			enableCheckpoints: true,
			writeDelayMs: 1000,
			mode: "default",
			experiments: {} as Record<ExperimentId, boolean>,
			customModes: [],
			maxOpenTabsContext: 20,
			maxWorkspaceFiles: 100,
			apiConfiguration: { providerId: "openrouter" } as ProviderSettings,
			telemetrySetting: "unset",
			showRooIgnoredFiles: true,
			enableSubfolderRules: false,
			renderContext: "sidebar",
			maxReadFileLine: 500,
			showAutoApproveMenu: false,
			cloudUserInfo: null,
			organizationAllowList: { allowAll: true, providers: {} },
			autoCondenseContext: true,
			autoCondenseContextPercent: 100,
			cloudIsAuthenticated: false,
			sharingEnabled: false,
			publicSharingEnabled: false,
			profileThresholds: {},
			hasOpenedModeSelector: false, // Add the new required property
			maxImageFileSize: 5,
			maxTotalImageSize: 20,
			kilocodeDefaultModel: openRouterDefaultModelId,
			remoteControlEnabled: false,
			taskSyncEnabled: false,
			featureRoomoteControlEnabled: false,
			isBrowserSessionActive: false,
			checkpointTimeout: DEFAULT_CHECKPOINT_TIMEOUT_SECONDS, // Add the checkpoint timeout property
		}

		const prevState: ExtensionState = {
			...baseState,
			apiConfiguration: { modelMaxTokens: 1234, modelMaxThinkingTokens: 123 },
			experiments: {} as Record<ExperimentId, boolean>,
			checkpointTimeout: DEFAULT_CHECKPOINT_TIMEOUT_SECONDS - 5,
		}

		const newState: ExtensionState = {
			...baseState,
			apiConfiguration: { modelMaxThinkingTokens: 456, modelTemperature: 0.3 },
			experiments: {
				powerSteering: true,
				multiFileApplyDiff: true,
				preventFocusDisruption: false,
				morphFastApply: false, // kilocode_change
				speechToText: false, // kilocode_change
				newTaskRequireTodos: false,
				imageGeneration: false,
				runSlashCommand: false,
				nativeToolCalling: false,
				multipleNativeToolCalls: false,
				customTools: false,
			} as Record<ExperimentId, boolean>,
			checkpointTimeout: DEFAULT_CHECKPOINT_TIMEOUT_SECONDS + 5,
		}

		const result = mergeExtensionState(prevState, newState)

		expect(result.apiConfiguration).toEqual({
			modelMaxThinkingTokens: 456,
			modelTemperature: 0.3,
		})

		expect(result.experiments).toEqual({
			powerSteering: true,
			multiFileApplyDiff: true,
			preventFocusDisruption: false,
			morphFastApply: false, // kilocode_change
			speechToText: false, // kilocode_change
			newTaskRequireTodos: false,
			imageGeneration: false,
			runSlashCommand: false,
			nativeToolCalling: false,
			multipleNativeToolCalls: false,
			customTools: false,
		})
	})

	it("drops the previous taskMessage on an empty start-page snapshot", () => {
		const prevState = {
			version: "",
			clineMessages: [{ ts: 1, type: "say", say: "task", text: "previous prompt" }],
			taskMessage: { ts: 1, type: "say", say: "task", text: "previous prompt" },
			currentTaskItem: { id: "task-old", number: 1, ts: 1, task: "previous prompt" },
			apiConfiguration: { providerId: "openrouter" },
			experiments: {},
			customModePrompts: {},
			customSupportPrompts: {},
		} as unknown as ExtensionState
		const newState = {
			version: "",
			clineMessages: [],
			apiConfiguration: { providerId: "openrouter" },
			experiments: {},
			customModePrompts: {},
			customSupportPrompts: {},
		} as unknown as ExtensionState

		const result = mergeExtensionState(prevState, newState)
		expect(result.taskMessage).toBeUndefined()
		expect(result.currentTaskItem).toBeUndefined()
	})

	it("keeps the bound history item when cancel posts an empty page for the same chat", () => {
		const prevState = {
			version: "",
			clineMessages: [{ ts: 1, type: "say", say: "task", text: "live prompt" }],
			taskMessage: { ts: 1, type: "say", say: "task", text: "live prompt" },
			currentTaskItem: { id: "task-a", number: 1, ts: 1, task: "live prompt" },
			apiConfiguration: { providerId: "openrouter" },
			experiments: {},
			customModePrompts: {},
			customSupportPrompts: {},
		} as unknown as ExtensionState
		const newState = {
			version: "",
			clineMessages: [],
			transcriptPageTaskId: "task-a",
			transcriptPageInstanceId: "inst-a",
			apiConfiguration: { providerId: "openrouter" },
			experiments: {},
			customModePrompts: {},
			customSupportPrompts: {},
		} as unknown as ExtensionState

		const result = mergeExtensionState(prevState, newState)
		expect(result.currentTaskItem).toMatchObject({ id: "task-a", task: "live prompt" })
		expect(result.taskMessage).toEqual({ ts: 1, type: "say", say: "task", text: "live prompt" })
	})

	it("drops omitted isActivelyRunning when switching chats so a leftover true cannot leak", () => {
		const prevState = {
			version: "",
			clineMessages: [{ ts: 1, type: "say", say: "text", text: "A", partial: true }],
			currentTaskItem: { id: "task-a", number: 1, ts: 1, task: "A" },
			isActivelyRunning: true,
			apiConfiguration: { providerId: "openrouter" },
			experiments: {},
			customModePrompts: {},
			customSupportPrompts: {},
		} as unknown as ExtensionState
		const newState = {
			version: "",
			clineMessages: [{ ts: 2, type: "say", say: "text", text: "B", partial: true }],
			currentTaskItem: { id: "task-b", number: 2, ts: 2, task: "B" },
			transcriptPageTaskId: "task-b",
			transcriptPageInstanceId: "inst-b",
			apiConfiguration: { providerId: "openrouter" },
			experiments: {},
			customModePrompts: {},
			customSupportPrompts: {},
		} as unknown as ExtensionState

		const result = mergeExtensionState(prevState, newState)
		expect(result.isActivelyRunning).toBeUndefined()
		expect(result.currentTaskItem).toMatchObject({ id: "task-b" })
	})
})
