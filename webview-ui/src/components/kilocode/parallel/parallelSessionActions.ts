import { vscode } from "@/utils/vscode"

export const resumeParallelSession = (sessionId: string) => {
	vscode.postMessage({ type: "parallelSession.resume", text: sessionId })
}
