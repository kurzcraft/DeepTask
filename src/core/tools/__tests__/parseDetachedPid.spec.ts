import { isDetachedPidAlive, parseDetachedPid } from "../parseDetachedPid"

describe("parseDetachedPid", () => {
	const alive = () => true

	it("takes the last line-start pid= and ignores killed_old_pid=", () => {
		const text = ["killed_old_pid=1234", "pid=1683261", "LOG=EXTRA/output/rail_bg.log"].join("\n")
		expect(parseDetachedPid(text, alive)).toBe(1683261)
	})

	it("still matches pid= after ANSI wrapping", () => {
		expect(parseDetachedPid("\u001b[32mpid=4242\u001b[0m\n", alive)).toBe(4242)
	})

	it("does not treat killed_old_pid= as a live daemon", () => {
		expect(parseDetachedPid("killed_old_pid=9999\n", alive)).toBeUndefined()
	})

	it("matches pid= after OSC/shell-integration prefixes", () => {
		expect(parseDetachedPid("\u001b]633;C\u0007pid=1803516\n", alive)).toBe(1803516)
		expect(parseDetachedPid("prompt$ pid=1803516\n", alive)).toBe(1803516)
	})

	it("skips a later dead heartbeat pid= in favor of the live child", () => {
		const alive = (pid: number) => pid === 2256695
		const text = ["pid=2256695", "heartbeat pid=2256674"].join("\n")
		expect(parseDetachedPid(text, alive)).toBe(2256695)
	})

	it("returns undefined when every pid= is dead", () => {
		expect(parseDetachedPid("pid=1\npid=2\n", () => false)).toBeUndefined()
	})

	it("treats a live pid= as still attached", () => {
		expect(isDetachedPidAlive(`pid=${process.pid}\n`)).toBe(true)
	})

	it("does not treat a dead pid= as still attached", () => {
		expect(isDetachedPidAlive("pid=1\n")).toBe(false)
	})

	it("promotes a live child when pid= names a dead wrapper", () => {
		const alive = (pid: number) => pid === 42
		const childrenOf = (pid: number) => (pid === 7 ? [42] : [])
		expect(parseDetachedPid("pid=7\n", alive, childrenOf)).toBe(42)
	})

	it("promotes a live grandchild when the wrapper and child are already gone", () => {
		const alive = (pid: number) => pid === 99
		const childrenOf = (pid: number) => {
			if (pid === 7) {
				return [8]
			}
			if (pid === 8) {
				return [99]
			}
			return []
		}
		expect(parseDetachedPid("pid=7\n", alive, childrenOf)).toBe(99)
	})

	it("does not invent a pid when the dead wrapper has no live descendants", () => {
		expect(
			parseDetachedPid(
				"pid=7\n",
				() => false,
				() => [8],
			),
		).toBeUndefined()
	})

	it("does not treat process-table pid=N ppid= dumps as a daemon", () => {
		expect(parseDetachedPid("pid=515088 ppid=1 pgrp=515088 sid=515088 tty=0\n", alive)).toBeUndefined()
	})
})
