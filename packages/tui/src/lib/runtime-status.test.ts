import { describe, expect, test } from "bun:test";
import {
	formatRuntimeStatus,
	isRuntimeActive,
	type RuntimeStatusState,
	transitionRuntimeStatus,
} from "./runtime-status";

const instanceId = "0a1b2c3d-4e5f-6789-abcd-ef0123456789";

describe("transitionRuntimeStatus", () => {
	test("launch-rejected reports an error without an instance id", () => {
		expect(transitionRuntimeStatus({ type: "launch-rejected", error: "Set YELLO_TUI_AGENT_COMMAND" })).toEqual({
			status: "error",
			error: "Set YELLO_TUI_AGENT_COMMAND",
		});
	});

	test("launch enters starting with the new instance id", () => {
		expect(transitionRuntimeStatus({ type: "launch", instanceId })).toEqual({ status: "starting", instanceId });
	});

	test("spawned enters running", () => {
		expect(transitionRuntimeStatus({ type: "spawned", instanceId })).toEqual({ status: "running", instanceId });
	});

	test("clean exit (code 0) stops without an error", () => {
		expect(transitionRuntimeStatus({ type: "exited", code: 0, instanceId })).toEqual({
			status: "stopped",
			instanceId,
		});
	});

	test("signal exit (code null) stops without an error", () => {
		expect(transitionRuntimeStatus({ type: "exited", code: null, instanceId })).toEqual({
			status: "stopped",
			instanceId,
		});
	});

	test("non-zero exit errors with the exit code", () => {
		expect(transitionRuntimeStatus({ type: "exited", code: 137, instanceId })).toEqual({
			status: "error",
			instanceId,
			error: "exit 137",
		});
	});

	test("spawn-error errors with the failure message", () => {
		expect(transitionRuntimeStatus({ type: "spawn-error", error: "spawn sh ENOENT", instanceId })).toEqual({
			status: "error",
			instanceId,
			error: "spawn sh ENOENT",
		});
	});

	test("spawn-error before launch (token mint failure path) keeps the instance id optional", () => {
		expect(transitionRuntimeStatus({ type: "spawn-error", error: "Failed to mint agent token" })).toEqual({
			status: "error",
			error: "Failed to mint agent token",
		});
	});

	test("stop enters stopped and preserves the instance id when known", () => {
		expect(transitionRuntimeStatus({ type: "stop", instanceId })).toEqual({ status: "stopped", instanceId });
		expect(transitionRuntimeStatus({ type: "stop" })).toEqual({ status: "stopped" });
	});

	test("full lifecycle: launch -> spawned -> exited", () => {
		const starting = transitionRuntimeStatus({ type: "launch", instanceId });
		expect(starting.status).toBe("starting");
		const running = transitionRuntimeStatus({ type: "spawned", instanceId: starting.instanceId ?? "" });
		expect(running.status).toBe("running");
		const done = transitionRuntimeStatus({ type: "exited", code: 0, instanceId: running.instanceId });
		expect(done).toEqual({ status: "stopped", instanceId });
	});
});

describe("isRuntimeActive", () => {
	test("starting and running are active", () => {
		expect(isRuntimeActive({ status: "starting" })).toBe(true);
		expect(isRuntimeActive({ status: "running" })).toBe(true);
	});

	test("stopped, error, and missing states are inactive", () => {
		expect(isRuntimeActive({ status: "stopped" })).toBe(false);
		expect(isRuntimeActive({ status: "error" })).toBe(false);
		expect(isRuntimeActive(undefined)).toBe(false);
		expect(isRuntimeActive(null)).toBe(false);
	});
});

describe("formatRuntimeStatus", () => {
	test("includes a short instance id when present", () => {
		const state: RuntimeStatusState = { status: "running", instanceId };
		expect(formatRuntimeStatus(state)).toBe("running 0a1b2c3d");
	});

	test("falls back to the bare status", () => {
		expect(formatRuntimeStatus({ status: "error", error: "boom" })).toBe("error");
	});
});
