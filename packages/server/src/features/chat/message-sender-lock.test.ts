import { beforeEach, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({
	execute: vi.fn(),
	close: vi.fn(),
	release: vi.fn(),
	reserve: vi.fn(),
}));
vi.mock("@server/db", () => ({ dbPool: { reserve: calls.reserve } }));
vi.mock("@server/db/merge-relations", () => ({ mergeRelationDefinitions: () => ({}) }));
vi.mock("@server/db/relations", () => ({ relations: {} }));
vi.mock("@server/db/schema/auth", () => ({ authRelations: {} }));
vi.mock("drizzle-orm/bun-sql", () => ({ drizzle: () => ({ execute: calls.execute }) }));

import { withChatSendLock } from "./message-sender-lock";

beforeEach(() => {
	vi.resetAllMocks();
	calls.reserve.mockResolvedValue({ close: calls.close, release: calls.release });
	calls.execute.mockResolvedValue([]);
});
it("holds one reserved session through the callback and releases it after unlocking", async () => {
	const result = await withChatSendLock("key", async () => {
		expect(calls.execute).toHaveBeenCalledTimes(1);
		expect(calls.release).not.toHaveBeenCalled();
		return "receipt";
	});
	expect(result).toBe("receipt");
	expect(calls.reserve).toHaveBeenCalledTimes(1);
	expect(calls.execute).toHaveBeenCalledTimes(2);
	expect(calls.close).not.toHaveBeenCalled();
	expect(calls.release).toHaveBeenCalledTimes(1);
	expect(calls.execute.mock.invocationCallOrder[1]).toBeLessThan(calls.release.mock.invocationCallOrder[0] ?? 0);
});
it("unlocks and releases the session when sending fails", async () => {
	await expect(
		withChatSendLock("key", async () => {
			throw new Error("Send failed");
		}),
	).rejects.toThrow("Send failed");
	expect(calls.execute).toHaveBeenCalledTimes(2);
	expect(calls.close).not.toHaveBeenCalled();
	expect(calls.release).toHaveBeenCalledTimes(1);
});
it("closes a potentially locked session before returning it to the pool", async () => {
	calls.execute.mockResolvedValueOnce([]).mockRejectedValueOnce(new Error("Unlock failed"));
	await expect(withChatSendLock("key", async () => "receipt")).rejects.toThrow("Unlock failed");
	expect(calls.close).toHaveBeenCalledWith({ timeout: 0 });
	expect(calls.release).toHaveBeenCalledTimes(1);
	expect(calls.close.mock.invocationCallOrder[0]).toBeLessThan(calls.release.mock.invocationCallOrder[0] ?? 0);
});
it("cleans up when acquiring the lock fails", async () => {
	calls.execute.mockRejectedValueOnce(new Error("Lock failed"));
	const run = vi.fn();
	await expect(withChatSendLock("key", run)).rejects.toThrow("Lock failed");
	expect(run).not.toHaveBeenCalled();
	expect(calls.execute).toHaveBeenCalledTimes(2);
	expect(calls.release).toHaveBeenCalledTimes(1);
});
