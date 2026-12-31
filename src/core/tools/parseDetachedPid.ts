import fs from "fs"

/**
 * Parse a live child pid from fork-and-exit command output.
 * Only a bare `pid=` token counts; `killed_old_pid=` must not match.
 * VS Code PTY / shell-integration OSC sequences often prefix the line.
 *
 * Heartbeat logs often reprint `pid=$$` after the canonical `pid=<child>`
 * line. Take the last still-alive match so a dead parent does not steal
 * the rail row (getActiveCommands drops dead pids).
 *
 * Fork wrappers often print `pid=$$` (the bash parent) then exit. By the
 * time onCompleted/onLine parses that line the wrapper is dead, so promote
 * the first still-alive child / grandchild instead of dropping the rail.
 */
export function isPidAlive(pid: number | undefined): boolean {
	if (!pid || pid <= 1 || !Number.isInteger(pid)) {
		return false
	}
	try {
		process.kill(pid, 0)
		return true
	} catch {
		return false
	}
}

function parseProcPpid(stat: string): number | undefined {
	const close = stat.lastIndexOf(")")
	if (close < 0) {
		return undefined
	}
	const rest = stat
		.slice(close + 1)
		.trim()
		.split(/\s+/)
	// proc(5): after comm, field 2 is state, field 3 is ppid.
	const ppid = Number.parseInt(rest[1] ?? "", 10)
	return Number.isInteger(ppid) && ppid > 0 ? ppid : undefined
}

export function listChildPids(pid: number): number[] {
	if (!pid || pid <= 1 || !Number.isInteger(pid)) {
		return []
	}
	try {
		const raw = fs.readFileSync(`/proc/${pid}/task/${pid}/children`, "utf8")
		return raw
			.trim()
			.split(/\s+/)
			.map((token) => Number.parseInt(token, 10))
			.filter((child) => Number.isInteger(child) && child > 1)
	} catch {
		// Parent already gone: children are often still listed with this ppid
		// until the kernel reaps/reparents them. Scan /proc/*/stat once.
		try {
			const out: number[] = []
			for (const name of fs.readdirSync("/proc")) {
				if (!/^\d+$/.test(name)) {
					continue
				}
				const child = Number.parseInt(name, 10)
				if (child <= 1) {
					continue
				}
				try {
					const stat = fs.readFileSync(`/proc/${child}/stat`, "utf8")
					if (parseProcPpid(stat) === pid) {
						out.push(child)
					}
				} catch {
					// process exited mid-scan
				}
			}
			return out
		} catch {
			return []
		}
	}
}

function firstLiveDescendant(
	pid: number,
	alive: (pid: number) => boolean,
	childrenOf: (pid: number) => number[],
	depth = 0,
): number | undefined {
	if (depth > 3) {
		return undefined
	}
	for (const child of childrenOf(pid)) {
		if (alive(child)) {
			return child
		}
		const nested = firstLiveDescendant(child, alive, childrenOf, depth + 1)
		if (nested) {
			return nested
		}
	}
	return undefined
}

export function parseDetachedPid(
	text: string | undefined,
	alive: (pid: number) => boolean = isPidAlive,
	childrenOf: (pid: number) => number[] = listChildPids,
): number | undefined {
	if (!text) {
		return undefined
	}
	const stripped = text
		.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, "")
		.replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, "")
		.replace(/\u001b./g, "")
	// Negative lookbehind: killed_old_pid= has '_' before pid=, so it is skipped.
	// `(?=\s*$)` rejects `pid=<n> ppid=...` process-table lines from ordinary
	// diagnostic commands that reprint an already-tracked daemon.
	const matches = [...stripped.matchAll(/(?<![A-Za-z0-9_])pid=(\d+)(?=\s*$)/gm)]
	for (let i = matches.length - 1; i >= 0; i--) {
		const pid = Number.parseInt(matches[i]![1]!, 10)
		if (!Number.isInteger(pid) || pid <= 1) {
			continue
		}
		if (alive(pid)) {
			return pid
		}
		const promoted = firstLiveDescendant(pid, alive, childrenOf)
		if (promoted) {
			return promoted
		}
	}
	return undefined
}

export function isDetachedPidAlive(output: string | undefined | null): boolean {
	return parseDetachedPid(output ?? undefined) !== undefined
}
