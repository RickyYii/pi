import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentSessionRuntime } from "../../../src/core/agent-session-runtime.ts";
import { runPrintMode } from "../../../src/modes/print-mode.ts";
import { createHarness, type Harness } from "../harness.ts";

const stdout = vi.hoisted(() => ({ lines: [] as string[] }));

vi.mock("../../../src/core/output-guard.js", () => ({
	flushRawStdout: vi.fn(async () => {}),
	waitForRawStdoutBackpressure: vi.fn(async () => {}),
	writeRawStdout: (line: string) => {
		stdout.lines.push(line);
	},
}));

const OVERFLOW_ERROR = "prompt is too long: 213462 tokens > 200000 maximum";

// https://github.com/earendil-works/pi/issues/12208
describe("issue #12208 print mode exit code after context overflow", () => {
	const harnesses: Harness[] = [];

	afterEach(() => {
		while (harnesses.length > 0) {
			harnesses.pop()?.cleanup();
		}
		stdout.lines = [];
		vi.restoreAllMocks();
	});

	async function createOverflowHarness(compaction: "fails" | "succeeds"): Promise<Harness> {
		const harness = await createHarness({
			settings: { compaction: { keepRecentTokens: 1 } },
			extensionFactories:
				compaction === "succeeds"
					? [
							(pi) => {
								pi.on("session_before_compact", async (event) => ({
									compaction: {
										summary: "overflow compacted",
										firstKeptEntryId: event.preparation.firstKeptEntryId,
										tokensBefore: event.preparation.tokensBefore,
										details: {},
									},
								}));
							},
						]
					: [],
		});
		harnesses.push(harness);
		harness.setResponses([fauxAssistantMessage("one"), fauxAssistantMessage("two")]);
		await harness.session.prompt("first");
		await harness.session.prompt("second");
		if (compaction === "fails") {
			// The model request for the third prompt goes through. The summary request of the recovery compaction throws.
			const streamFunction = harness.session.agent.streamFunction;
			let calls = 0;
			harness.session.agent.streamFunction = (...args) => {
				if (++calls > 1) throw new Error("summary generator blew up");
				return streamFunction(...args);
			};
		}
		return harness;
	}

	function runtimeFor(harness: Harness): AgentSessionRuntime {
		return {
			session: harness.session,
			setRebindSession: () => {},
			takeUnreportedDiagnostics: () => [],
			dispose: async () => {},
		} as unknown as AgentSessionRuntime;
	}

	it.each(["text", "json"] as const)("exits 1 in %s mode when overflow recovery fails", async (mode) => {
		const harness = await createOverflowHarness("fails");
		harness.setResponses([fauxAssistantMessage("", { stopReason: "error", errorMessage: OVERFLOW_ERROR })]);
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

		const exitCode = await runPrintMode(runtimeFor(harness), { mode, initialMessage: "third" });

		expect(harness.eventsOfType("compaction_end").at(-1)).toMatchObject({
			reason: "overflow",
			willRetry: false,
			errorMessage: "Context overflow recovery failed: summary generator blew up",
		});
		// The failed reply is gone from the state, which is what hid the failure from the exit code.
		expect(harness.session.state.messages.at(-1)?.role).not.toBe("assistant");
		expect(exitCode).toBe(1);
		if (mode === "text") {
			expect(errorSpy).toHaveBeenCalledWith(OVERFLOW_ERROR);
		} else {
			expect(errorSpy).not.toHaveBeenCalled();
			const lines = stdout.lines.flatMap((line) => line.split("\n")).filter((line) => line.trim().length > 0);
			expect(() => lines.map((line) => JSON.parse(line))).not.toThrow();
		}
	});

	it.each(["text", "json"] as const)("exits 0 in %s mode when overflow recovery succeeds", async (mode) => {
		const harness = await createOverflowHarness("succeeds");
		harness.setResponses([
			fauxAssistantMessage("", { stopReason: "error", errorMessage: OVERFLOW_ERROR }),
			fauxAssistantMessage("recovered"),
		]);
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

		const exitCode = await runPrintMode(runtimeFor(harness), { mode, initialMessage: "third" });

		expect(harness.eventsOfType("compaction_end").at(-1)).toMatchObject({ reason: "overflow", willRetry: true });
		expect(harness.session.getLastAssistantText()).toBe("recovered");
		expect(exitCode).toBe(0);
		expect(errorSpy).not.toHaveBeenCalled();
	});
});
