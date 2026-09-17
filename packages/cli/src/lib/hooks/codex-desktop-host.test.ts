import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync } from "node:fs";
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

test("automatic selection prefers the hosting daemon, then the desktop owner, otherwise reports unavailable delivery", async () => {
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
	await expect(codexTransportEndpoint("other", undefined, signal)).rejects.toMatchObject({
		code: "codex_delivery_unavailable",
	});
	expect(desktop.requests.some((request) => request.method?.startsWith("thread-follower-"))).toBe(false);
});

test("explicit socket selection never switches routes and rejects missing or stale sockets", async () => {
	const { directory, desktop } = await fixture();
	const signal = AbortSignal.timeout(5000);
	const daemon = fakeCodexServer();
	cleanup.push(() => daemon.close());
	expect(await codexTransportEndpoint("one", daemon.path, signal)).toEqual({ nativeSocket: daemon.path });
	await expect(codexTransportEndpoint("one", "/tmp/yello-missing-explicit.sock", signal)).rejects.toMatchObject({
		code: "codex_daemon_required",
	});
	const live = join(directory, "live.sock");
	const stale = join(directory, "stale.sock");
	const server = Bun.serve({ unix: live, fetch: () => new Response() });
	renameSync(live, stale);
	server.stop(true);
	expect(existsSync(stale)).toBe(true);
	await expect(codexTransportEndpoint("one", stale, signal)).rejects.toMatchObject({ code: "codex_daemon_required" });
	expect(desktop.requests).toHaveLength(0);
});

test("unsupported or unloaded desktop tasks report unavailable delivery", async () => {
	const { desktop } = await fixture();
	desktop.behaviors.set("thread-owner-discovery", [{ kind: "result", value: { supportsUntrustedAppInput: false } }]);
	await expect(codexTransportEndpoint("one", undefined, AbortSignal.timeout(1000))).rejects.toMatchObject({
		code: "codex_delivery_unavailable",
	});
	desktop.state.thread.threadRuntimeStatus = { type: "notLoaded" };
	await expect(codexTransportEndpoint("one", undefined, AbortSignal.timeout(1000))).rejects.toMatchObject({
		code: "codex_delivery_unavailable",
	});
});

test("cancelled discovery cannot mask cancellation as unavailable delivery", async () => {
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
