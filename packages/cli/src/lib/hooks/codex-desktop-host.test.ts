import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { CodexDesktopAdapter } from "@/lib/delivery/codex-desktop";
import { fakeCodexDesktop } from "@/lib/delivery/fixtures/fake-codex-desktop";
import { fakeCodexServer } from "@/lib/delivery/fixtures/fake-codex-server";
import { prepareCodexStartup } from "./codex-startup";
import { codexTransportEndpoint } from "./host-connection";

const cleanup: Array<() => void | Promise<void>> = [];

afterEach(async () => {
	while (cleanup.length) await cleanup.pop()?.();
});

async function fixture() {
	const directory = mkdtempSync("/tmp/yello-desktop-host-");
	const previous = process.env.CODEX_HOME;
	process.env.CODEX_HOME = directory;
	cleanup.push(() => {
		if (previous === undefined) delete process.env.CODEX_HOME;
		else process.env.CODEX_HOME = previous;
		rmSync(directory, { recursive: true, force: true });
	});
	mkdirSync(join(directory, "ipc"));
	mkdirSync(join(directory, "app-server-control"));
	const desktop = await fakeCodexDesktop("one", join(directory, "ipc", "ipc.sock"));
	cleanup.push(() => desktop.close());

	return { directory, desktop };
}

test("automatic selection prefers the hosting daemon, then the desktop owner, then hooks", async () => {
	const { directory, desktop } = await fixture();
	const signal = AbortSignal.timeout(5000);
	const daemon = fakeCodexServer();
	cleanup.push(() => daemon.close());
	const nativeSocket = join(directory, "app-server-control", "app-server-control.sock");
	symlinkSync(daemon.path, nativeSocket);
	expect(await codexTransportEndpoint("one", undefined, signal)).toEqual({ nativeSocket });
	expect(desktop.requests).toHaveLength(0);
	daemon.state.thread.status = { type: "notLoaded" };
	expect(await codexTransportEndpoint("one", undefined, signal)).toEqual({ desktopSocket: desktop.path });
	expect(await codexTransportEndpoint("other", undefined, signal)).toEqual({});
	expect(desktop.requests.some((request) => request.method?.startsWith("thread-follower-"))).toBe(false);
});

test("explicit socket selection never switches routes and a missing socket remains an error", async () => {
	const { desktop } = await fixture();
	const signal = AbortSignal.timeout(5000);
	const daemon = fakeCodexServer();
	cleanup.push(() => daemon.close());
	expect(await codexTransportEndpoint("one", daemon.path, signal)).toEqual({ nativeSocket: daemon.path });
	await expect(codexTransportEndpoint("one", "/tmp/yello-missing-explicit.sock", signal)).rejects.toMatchObject({
		code: "codex_daemon_required",
	});
	expect(desktop.requests).toHaveLength(0);
});

test("unsupported desktop capabilities fall back to hooks during automatic discovery", async () => {
	const { desktop } = await fixture();
	desktop.behaviors.set("thread-owner-discovery", [{ kind: "result", value: { supportsUntrustedAppInput: false } }]);
	expect(await codexTransportEndpoint("one", undefined, AbortSignal.timeout(1000))).toEqual({});
	desktop.state.thread.threadRuntimeStatus = { type: "notLoaded" };
	expect(await codexTransportEndpoint("one", undefined, AbortSignal.timeout(1000))).toEqual({});
});

test("cancelled discovery cannot silently choose hooks", async () => {
	await fixture();
	await expect(codexTransportEndpoint("one", undefined, AbortSignal.abort())).rejects.toBeInstanceOf(Error);
});

test("desktop startup attaches while approval is pending and later snapshots wake delivery", async () => {
	const { desktop } = await fixture();
	desktop.state.thread.threadRuntimeStatus = { type: "active", activeFlags: ["waitingOnApproval"] };
	const adapter = CodexDesktopAdapter.forSocket("one", desktop.path);
	cleanup.push(() => adapter.close());

	const startup = await prepareCodexStartup(adapter, () => {
		throw new Error("unexpected startup failure");
	});

	cleanup.push(() => startup.close());
	expect(startup.ready()).toBe(true);
	expect(await adapter.ready()).toBe(false);
	const changed = Promise.withResolvers<void>();
	adapter.onReadinessChange(changed.resolve);
	desktop.state.thread.threadRuntimeStatus = { type: "idle" };
	desktop.snapshot();
	await changed.promise;
	expect(await adapter.ready()).toBe(true);
});
