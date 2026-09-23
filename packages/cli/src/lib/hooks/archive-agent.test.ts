import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateKeypair } from "@auth/agent";
import { FileAgentStorage } from "@/lib/agent-storage";
import { expireArchivedAgent } from "./archive-agent";

const directories: string[] = [];

afterEach(() => {
	for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

async function fixture(
	kind: "ephemeral" | "persistent" = "ephemeral",
	owner: "startup" | "manual" | false = "startup",
) {
	const directory = mkdtempSync(join(tmpdir(), "yello-archive-agent-"));
	directories.push(directory);
	const storage = new FileAgentStorage(join(directory, "state.json"));
	const contextKey = "codex:thread-1";
	const serverUrl = "https://test.example";
	const agentId = crypto.randomUUID();
	const profileId = crypto.randomUUID();
	const handle = "alice/helper";
	await storage.setAgentConnection(agentId, {
		agentId,
		hostId: "host",
		issuer: `${serverUrl}/api/auth`,
		providerName: "Yello",
		mode: "delegated",
		agentKeypair: await generateKeypair(),
		capabilityGrants: [],
		createdAt: Date.now(),
	});
	storage.setIdentity(handle, agentId, serverUrl, { profileId, kind });
	const identity = storage.getIdentity(handle, serverUrl)!;
	const assignment = storage.assignSession(contextKey, null, identity);
	storage.setNativeAttachment({
		version: 1,
		kind: "native-attachment",
		contextKey,
		serverUrl,
		assignmentRevision: assignment.revision,
		identity: { ...identity, profileId },
		connection: { registration: join(directory, "registration.json"), generation: crypto.randomUUID() },
	});

	if (owner === "startup")
		storage.reserveStartup(
			{
				version: 1,
				contextKey,
				serverUrl,
				attemptId: `agent-${crypto.randomUUID()}`,
				phase: "selected",
				expectedRevision: assignment.revision,
				identity,
				assignmentRevision: assignment.revision,
			},
			{
				name: "Helper",
				username: "helper",
				phase: "complete",
				agentId,
				identities: [],
			},
		);
	else if (owner === "manual")
		storage.setProvisioning(contextKey, serverUrl, {
			name: "Helper",
			username: "helper",
			phase: "complete",
			agentId,
			identities: [],
		});

	return { storage, contextKey, agentId, serverUrl };
}

test("archiving retires its own ephemeral runtime and clears confirmed credentials", async () => {
	const { storage, contextKey, agentId } = await fixture();
	let called = 0;

	const result = await expireArchivedAgent(contextKey, storage, async (_storage, target, assertCurrent) => {
		called++;
		expect(target).toBe(agentId);
		assertCurrent?.();

		return { attempted: true, status: "confirmed" };
	});

	expect(result?.status).toBe("confirmed");
	expect(called).toBe(1);
	expect(await storage.getAgentConnection(agentId)).toBeNull();
});

test("archiving retires a runtime manually created for the thread", async () => {
	const { storage, contextKey, agentId } = await fixture("ephemeral", "manual");

	const result = await expireArchivedAgent(contextKey, storage, async (_storage, target, assertCurrent) => {
		expect(target).toBe(agentId);
		assertCurrent?.();

		return { attempted: true, status: "confirmed" };
	});

	expect(result?.status).toBe("confirmed");
});

test("legacy attachments without kind use the owned identity's lifecycle", async () => {
	const { storage, contextKey } = await fixture();
	const attachment = storage.getNativeAttachment(contextKey)!;
	storage.setNativeAttachment({
		...attachment,
		identity: { ...attachment.identity, kind: undefined },
	});
	let revoked = false;

	await expireArchivedAgent(contextKey, storage, async () => {
		revoked = true;

		return { attempted: true, status: "confirmed" };
	});

	expect(revoked).toBe(true);
});

test("reselecting the task's original ephemeral runtime keeps archive ownership", async () => {
	const { storage, contextKey, serverUrl } = await fixture();
	const original = storage.getNativeAttachment(contextKey)!;
	const cleared = storage.clearAssignment(contextKey, original.assignmentRevision);
	const identity = storage.getIdentity(original.identity.handle, serverUrl)!;
	const assignment = storage.assignSession(contextKey, cleared.revision, identity);
	storage.setNativeAttachment({
		...original,
		assignmentRevision: assignment.revision,
	});
	let revoked = false;

	await expireArchivedAgent(contextKey, storage, async () => {
		revoked = true;

		return { attempted: true, status: "confirmed" };
	});

	expect(revoked).toBe(true);
});

test("an archive leaves persistent and borrowed runtimes active", async () => {
	for (const [kind, owner] of [
		["persistent", "startup"],
		["ephemeral", false],
	] as const) {
		const { storage, contextKey, agentId } = await fixture(kind, owner);
		let called = false;

		expect(
			await expireArchivedAgent(contextKey, storage, async () => {
				called = true;

				return { attempted: true, status: "confirmed" };
			}),
		).toBeUndefined();
		expect(called).toBe(false);
		expect(await storage.getAgentConnection(agentId)).not.toBeNull();
	}
});

test("a changed assignment cannot revoke the old runtime", async () => {
	const { storage, contextKey } = await fixture();
	await expect(
		expireArchivedAgent(contextKey, storage, async (_storage, _agentId, assertCurrent) => {
			const attachment = storage.getNativeAttachment(contextKey)!;
			storage.setNativeAttachment({
				...attachment,
				identity: { ...attachment.identity, agentId: crypto.randomUUID() },
			});
			assertCurrent?.();

			return { attempted: true, status: "confirmed" };
		}),
	).rejects.toThrow("assignment changed");
});
