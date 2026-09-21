import { captureServerUsage } from "@server/infra/server-usage";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	userFindFirst: vi.fn(),
	agentAuthFindFirst: vi.fn(),
	agentCapabilityGrantFindMany: vi.fn(),
	agentProfileFindFirst: vi.fn(),
	approvalRequestFindFirst: vi.fn(),
	approveCapability: vi.fn(),
	insert: vi.fn(),
	revokeAgent: vi.fn(),
	update: vi.fn(),
	select: vi.fn(),
	transaction: vi.fn(),
}));

vi.mock("@server/infra/server-usage", () => ({ captureServerUsage: vi.fn() }));

vi.mock("@server/db", () => ({
	db: {
		query: {
			user: { findFirst: mocks.userFindFirst },
			agentAuth: { findFirst: mocks.agentAuthFindFirst },
			agentCapabilityGrant: { findMany: mocks.agentCapabilityGrantFindMany },
			agentProfile: { findFirst: mocks.agentProfileFindFirst },
			approvalRequest: { findFirst: mocks.approvalRequestFindFirst },
		},
		insert: mocks.insert,
		update: mocks.update,
		select: mocks.select,
		transaction: mocks.transaction,
	},
}));

vi.mock("@server/features/auth/auth", () => ({
	auth: {
		api: {
			approveCapability: mocks.approveCapability,
			revokeAgent: mocks.revokeAgent,
		},
	},
}));

import {
	activateEphemeralAgentRuntime,
	approveDeviceRuntime,
	bindPersistentAgentRuntime,
	denyEphemeralAgentRuntime,
	getPendingAgentApproval,
} from "./agent-runtime-binding";

const userId = "00000000-0000-4000-8000-000000000001";

const profileId = "00000000-0000-4000-8000-000000000002";

const newAgentAuthId = "00000000-0000-4000-8000-000000000003";

const oldAgentAuthId = "00000000-0000-4000-8000-000000000004";

const deviceCode = "00000000-0000-4000-8000-000000000005";

const profile = {
	id: profileId,
	name: "Researcher",
	username: "researcher",
	description: null,
	image: null,
	visibility: "private" as const,
	kind: "persistent" as const,
	userId,
	organizationId: null,
	agentAuthId: oldAgentAuthId as string | null,
	createdAt: new Date("2026-01-01T00:00:00.000Z"),
	updatedAt: new Date("2026-01-01T00:00:00.000Z"),
};

const approval = {
	id: deviceCode,
	agentId: newAgentAuthId,
	status: "pending",
	bindingMessage: 'Bind this runtime to persistent profile "alice/researcher".',
	expiresAt: new Date(Date.now() + 60_000),
};

const runtime = { id: newAgentAuthId, name: "Runtime agent", status: "active", userId };

function approvalInput() {
	return {
		headers: new Headers(),
		approvalId: deviceCode,
		userCode: "ABCD-1234",
		capabilities: ["profile:read"],
		userId,
	};
}

function ephemeralInput() {
	return {
		headers: new Headers(),
		agentId: newAgentAuthId,
		userCode: "ABCD-1234",
		userId,
		organizationId: null,
		username: "session-agent",
		isPublic: false,
	};
}

function bindInput() {
	return {
		headers: new Headers(),
		agentId: newAgentAuthId,
		userCode: "ABCD-1234",
		capabilities: ["profile:read"],
		userId,
		targetAgentId: profileId,
	};
}

function mockInsert(result: unknown[] | Error) {
	mocks.insert.mockReturnValue({
		values: () => ({
			onConflictDoNothing: () => ({
				returning: async () => {
					if (result instanceof Error) throw result;

					return result;
				},
			}),
		}),
	});
}

function mockUpdate(result: unknown[] | Error) {
	mocks.update.mockReturnValue({
		set: () => ({
			where: () => ({
				returning: async () => {
					if (result instanceof Error) throw result;

					return result;
				},
			}),
		}),
	});
}

describe("agent runtime lifecycle", () => {
	beforeEach(() => {
		vi.resetAllMocks();
		mocks.userFindFirst.mockResolvedValue({ id: userId, username: "alice" });
		mocks.select.mockReturnValue({ from: () => ({ where: () => ({ for: async () => [runtime] }) }) });
		mocks.transaction.mockImplementation(async (operation) =>
			operation({
				select: mocks.select,
				insert: mocks.insert,
				query: { agentProfile: { findFirst: mocks.agentProfileFindFirst } },
			}),
		);
		mocks.approvalRequestFindFirst.mockResolvedValue(approval);
		mocks.agentAuthFindFirst.mockResolvedValue(runtime);
		mocks.agentCapabilityGrantFindMany.mockResolvedValue([{ capability: "profile:read" }]);
		mocks.approveCapability.mockResolvedValue(Response.json({ status: "approved", agentId: newAgentAuthId }));
		mocks.revokeAgent.mockResolvedValue(Response.json({ status: "revoked" }));
	});

	it("delegates approval to Agent Auth and verifies the resulting runtime owner", async () => {
		await expect(approveDeviceRuntime(approvalInput())).resolves.toEqual({
			ok: true,
			runtime: { id: newAgentAuthId, name: "Runtime agent" },
		});
		expect(mocks.approveCapability).toHaveBeenCalledWith(
			expect.objectContaining({
				body: {
					approval_id: deviceCode,
					user_code: "ABCD-1234",
					action: "approve",
					capabilities: ["profile:read"],
				},
			}),
		);
	});

	it("preserves Agent Auth approval failures", async () => {
		mocks.approveCapability.mockResolvedValue(Response.json({ error: "invalid_user_code" }, { status: 403 }));

		const result = await approveDeviceRuntime(approvalInput());

		expect(result.ok).toBe(false);

		if (!result.ok) expect(result.response.status).toBe(403);
	});

	it("treats an already-approved request as an idempotent retry", async () => {
		mocks.approvalRequestFindFirst.mockResolvedValue({ ...approval, status: "approved" });

		await expect(approveDeviceRuntime(approvalInput())).resolves.toMatchObject({ ok: true });
		expect(mocks.approveCapability).not.toHaveBeenCalled();
	});

	it("accepts an Agent Auth already-resolved race after checking ownership", async () => {
		mocks.approveCapability.mockResolvedValue(
			Response.json({ error: "capability_request_already_resolved" }, { status: 412 }),
		);

		await expect(approveDeviceRuntime(approvalInput())).resolves.toMatchObject({ ok: true });
	});

	it("rejects a runtime that is not active for the current user", async () => {
		mocks.agentAuthFindFirst.mockResolvedValue({ ...runtime, userId: crypto.randomUUID() });

		const result = await approveDeviceRuntime(approvalInput());

		expect(result.ok).toBe(false);

		if (!result.ok) {
			expect(result.response.status).toBe(409);
			expect(await result.response.json()).toMatchObject({ error: "runtime_not_active" });
		}
	});

	it("previews only a code-verified unexpired pending runtime", async () => {
		mocks.agentAuthFindFirst.mockResolvedValue({
			id: newAgentAuthId,
			name: "Runtime agent",
			status: "pending",
			mode: "delegated",
		});

		await expect(getPendingAgentApproval({ agentId: newAgentAuthId, userCode: "abcd1234" })).resolves.toEqual({
			agentId: newAgentAuthId,
			name: "Runtime agent",
			status: "pending",
			mode: "delegated",
			capabilities: ["profile:read"],
			bindingMessage: 'Bind this runtime to persistent profile "alice/researcher".',
			expiresAt: approval.expiresAt.toISOString(),
		});
		expect(mocks.approvalRequestFindFirst).toHaveBeenCalledWith(
			expect.objectContaining({
				where: expect.objectContaining({
					agentId: { eq: newAgentAuthId },
					method: { eq: "device_authorization" },
					userCodeHash: { eq: expect.any(String) },
				}),
			}),
		);
	});

	it("previews a pending capability request for an already-active runtime", async () => {
		mocks.agentAuthFindFirst.mockResolvedValue({ ...runtime, mode: "delegated" });
		mocks.agentCapabilityGrantFindMany.mockResolvedValue([{ capability: "profile:publish" }]);
		await expect(getPendingAgentApproval({ agentId: newAgentAuthId, userCode: "ABCD-1234" })).resolves.toMatchObject({
			agentId: newAgentAuthId,
			status: "active",
			capabilities: ["profile:publish"],
		});
		expect(mocks.agentAuthFindFirst).toHaveBeenCalledWith(
			expect.objectContaining({ where: { id: { eq: newAgentAuthId }, status: { in: ["pending", "active"] } } }),
		);
	});

	it("does not preview an expired or unknown approval", async () => {
		mocks.approvalRequestFindFirst
			.mockResolvedValueOnce({ ...approval, expiresAt: new Date(Date.now() - 1) })
			.mockResolvedValueOnce(undefined);

		await expect(getPendingAgentApproval({ agentId: newAgentAuthId, userCode: "ABCD-1234" })).resolves.toBeNull();
		await expect(getPendingAgentApproval({ agentId: newAgentAuthId, userCode: "WRONG-CODE" })).resolves.toBeNull();
	});

	it("verifies the device code before delegating an exact denial", async () => {
		await expect(
			denyEphemeralAgentRuntime({
				headers: new Headers(),
				agentId: newAgentAuthId,
				userCode: "ABCD-1234",
			}),
		).resolves.toEqual({ ok: true, agentId: newAgentAuthId });
		expect(mocks.approvalRequestFindFirst).toHaveBeenCalledWith(
			expect.objectContaining({
				where: expect.objectContaining({
					agentId: { eq: newAgentAuthId },
					userCodeHash: { eq: expect.any(String) },
				}),
			}),
		);
		expect(mocks.approveCapability).toHaveBeenCalledWith(
			expect.objectContaining({
				body: {
					approval_id: deviceCode,
					user_code: "ABCD-1234",
					action: "deny",
				},
			}),
		);
	});

	it("does not delegate denial for an unknown or expired code", async () => {
		mocks.approvalRequestFindFirst.mockResolvedValue({ ...approval, expiresAt: new Date(Date.now() - 1) });

		const result = await denyEphemeralAgentRuntime({
			headers: new Headers(),
			agentId: newAgentAuthId,
			userCode: "WRONG-CODE",
		});

		expect(result.ok).toBe(false);

		if (!result.ok) expect(result.response.status).toBe(404);
		expect(mocks.approveCapability).not.toHaveBeenCalled();
	});

	it("creates an ephemeral profile from the approved runtime", async () => {
		const ephemeral = { ...profile, kind: "ephemeral" as const, agentAuthId: newAgentAuthId };
		mockInsert([ephemeral]);

		await expect(activateEphemeralAgentRuntime(ephemeralInput())).resolves.toEqual({
			ok: true,
			created: true,
			profile: ephemeral,
		});
		expect(mocks.approveCapability).toHaveBeenCalledWith(
			expect.objectContaining({
				body: {
					approval_id: deviceCode,
					user_code: "ABCD-1234",
					action: "approve",
					capabilities: ["profile:read"],
				},
			}),
		);
		expect(vi.mocked(captureServerUsage).mock.calls.map(([event]) => event)).toEqual([
			{ event: "agent_profile_created", kind: "ephemeral" },
			{ event: "agent_runtime_bound", kind: "ephemeral" },
		]);
	});

	it("returns an existing ephemeral profile after an insert conflict", async () => {
		const ephemeral = { ...profile, kind: "ephemeral" as const, agentAuthId: newAgentAuthId };
		mockInsert([]);
		mocks.agentProfileFindFirst.mockResolvedValueOnce(undefined).mockResolvedValueOnce(ephemeral);

		await expect(activateEphemeralAgentRuntime(ephemeralInput())).resolves.toEqual({
			ok: true,
			created: false,
			profile: ephemeral,
		});
		expect(captureServerUsage).not.toHaveBeenCalled();
	});

	it("distinguishes a username conflict from a runtime binding conflict", async () => {
		mockInsert([]);
		mocks.agentProfileFindFirst.mockResolvedValue(undefined);

		const result = await activateEphemeralAgentRuntime(ephemeralInput());

		expect(result.ok).toBe(false);

		if (!result.ok) expect(await result.response.json()).toMatchObject({ error: "username_taken" });
	});

	it("retries profile creation after Agent Auth approval won but the username conflicted", async () => {
		mockInsert([]);
		mocks.agentProfileFindFirst.mockResolvedValue(undefined);
		const first = await activateEphemeralAgentRuntime(ephemeralInput());
		expect(first.ok).toBe(false);

		mocks.approvalRequestFindFirst.mockResolvedValue({ ...approval, status: "approved" });
		const ephemeral = { ...profile, kind: "ephemeral" as const, agentAuthId: newAgentAuthId };
		mockInsert([ephemeral]);

		await expect(activateEphemeralAgentRuntime({ ...ephemeralInput(), username: "available-name" })).resolves.toEqual(
			{ ok: true, created: true, profile: ephemeral },
		);
		expect(mocks.approveCapability).toHaveBeenCalledTimes(1);
	});

	it("preserves unexpected profile creation failures", async () => {
		const error = new Error("insert failed");
		mockInsert(error);

		await expect(activateEphemeralAgentRuntime(ephemeralInput())).rejects.toBe(error);
		expect(captureServerUsage).not.toHaveBeenCalled();
	});

	it("does not approve a runtime for a profile the caller cannot own", async () => {
		mocks.agentProfileFindFirst.mockResolvedValue(undefined);

		const result = await bindPersistentAgentRuntime(bindInput());

		expect(result.ok).toBe(false);

		if (!result.ok) expect(result.response.status).toBe(404);
		expect(mocks.approveCapability).not.toHaveBeenCalled();
	});

	it("rejects a profile target that was not recorded by the approval request", async () => {
		mocks.agentProfileFindFirst.mockResolvedValue(profile);
		mocks.approvalRequestFindFirst.mockResolvedValue({
			...approval,
			bindingMessage: 'Bind this runtime to persistent profile "alice/another-profile".',
		});

		const result = await bindPersistentAgentRuntime(bindInput());

		expect(result.ok).toBe(false);

		if (!result.ok) expect(await result.response.json()).toMatchObject({ error: "binding_target_mismatch" });
		expect(mocks.approveCapability).not.toHaveBeenCalled();
	});

	it.each(["bob", null])("rejects a same-name profile under a different or missing owner (%s)", async (username) => {
		mocks.agentProfileFindFirst.mockResolvedValue(profile);
		mocks.userFindFirst.mockResolvedValue({ id: userId, username });

		const result = await bindPersistentAgentRuntime(bindInput());

		expect(result.ok).toBe(false);

		if (!result.ok) expect(await result.response.json()).toMatchObject({ error: "binding_target_mismatch" });
		expect(mocks.userFindFirst).toHaveBeenCalledWith({ where: { id: { eq: userId } } });
		expect(mocks.approveCapability).not.toHaveBeenCalled();
		expect(mocks.update).not.toHaveBeenCalled();
		expect(mocks.revokeAgent).not.toHaveBeenCalled();
	});

	it("rejects legacy approval requests that do not identify the owner", async () => {
		mocks.agentProfileFindFirst.mockResolvedValue(profile);
		mocks.approvalRequestFindFirst.mockResolvedValue({
			...approval,
			bindingMessage: 'Bind this runtime to persistent profile "researcher".',
		});
		const result = await bindPersistentAgentRuntime(bindInput());
		expect(result.ok).toBe(false);
		expect(mocks.approveCapability).not.toHaveBeenCalled();
		expect(mocks.update).not.toHaveBeenCalled();
		expect(mocks.revokeAgent).not.toHaveBeenCalled();
	});

	it("moves a persistent binding before revoking the previous runtime", async () => {
		const updated = { ...profile, agentAuthId: newAgentAuthId };
		mocks.agentProfileFindFirst.mockResolvedValue(profile);
		mockUpdate([updated]);

		await expect(bindPersistentAgentRuntime(bindInput())).resolves.toEqual({ ok: true, profile: updated });
		expect(mocks.revokeAgent).toHaveBeenCalledWith(expect.objectContaining({ body: { agent_id: oldAgentAuthId } }));
		expect(mocks.update.mock.invocationCallOrder[0]).toBeLessThan(mocks.revokeAgent.mock.invocationCallOrder[0] ?? 0);
		expect(captureServerUsage).toHaveBeenCalledExactlyOnceWith(
			{ event: "agent_runtime_bound", kind: "persistent" },
			{ userId },
		);
	});

	it("keeps a committed binding when cleanup revocation fails", async () => {
		const updated = { ...profile, agentAuthId: newAgentAuthId };
		mocks.agentProfileFindFirst.mockResolvedValue(profile);
		mocks.revokeAgent.mockRejectedValue(new Error("cleanup failed"));
		mockUpdate([updated]);

		await expect(bindPersistentAgentRuntime(bindInput())).resolves.toEqual({ ok: true, profile: updated });
		expect(captureServerUsage).toHaveBeenCalledExactlyOnceWith(
			{ event: "agent_runtime_bound", kind: "persistent" },
			{ userId },
		);
	});

	it("uses compare-and-swap to reject a concurrent binding change", async () => {
		mocks.agentProfileFindFirst.mockResolvedValue(profile);
		mockUpdate([]);

		const result = await bindPersistentAgentRuntime(bindInput());

		expect(result.ok).toBe(false);

		if (!result.ok) expect(await result.response.json()).toMatchObject({ error: "binding_conflict" });
		expect(mocks.revokeAgent).not.toHaveBeenCalled();
		expect(captureServerUsage).not.toHaveBeenCalled();
	});

	it("treats a unique-conflict winner with the requested binding as success", async () => {
		const updated = { ...profile, agentAuthId: newAgentAuthId };
		mocks.agentProfileFindFirst.mockResolvedValueOnce(profile).mockResolvedValueOnce(updated);
		mockUpdate(Object.assign(new Error("unique"), { code: "23505" }));

		await expect(bindPersistentAgentRuntime(bindInput())).resolves.toEqual({ ok: true, profile: updated });
		expect(captureServerUsage).not.toHaveBeenCalled();
	});
});
