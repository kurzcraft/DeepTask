// npx vitest src/components/chat/__tests__/CopyUserPromptButton.spec.tsx

import { render, screen, fireEvent } from "@/utils/test-utils"

import { useClipboard } from "@/components/ui/hooks"

import { CopyUserPromptButton } from "../CopyUserPromptButton"

vi.mock("@/components/ui/hooks")

vi.mock("react-i18next", () => ({
	useTranslation: () => ({
		t: (key: string) => key,
	}),
	initReactI18next: {
		type: "3rdParty",
		init: vi.fn(),
	},
}))

describe("CopyUserPromptButton", () => {
	const mockCopy = vi.fn()

	beforeEach(() => {
		vi.clearAllMocks()
		;(useClipboard as any).mockReturnValue({
			isCopied: false,
			copy: mockCopy,
		})
	})

	it("copies the full prompt when clicked", () => {
		render(<CopyUserPromptButton text="Full user prompt" />)

		fireEvent.click(screen.getByTestId("copy-user-prompt"))

		expect(mockCopy).toHaveBeenCalledWith("Full user prompt")
	})

	it("does not render when the prompt is empty", () => {
		const { container } = render(<CopyUserPromptButton text="" />)

		expect(container).toBeEmptyDOMElement()
		expect(screen.queryByTestId("copy-user-prompt")).not.toBeInTheDocument()
	})

	it("does not copy again while the copied state is active", () => {
		;(useClipboard as any).mockReturnValue({
			isCopied: true,
			copy: mockCopy,
		})

		render(<CopyUserPromptButton text="Full user prompt" />)
		fireEvent.click(screen.getByTestId("copy-user-prompt"))

		expect(mockCopy).not.toHaveBeenCalled()
	})
})
