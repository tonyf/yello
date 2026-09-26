import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateKeypair } from "@auth/agent";
import { FileAgentStorage, resolveSessionKey } from "@/lib/agent-storage";
import { expireArchivedAgent, expireEndedAgent } from "./archive-agent";

const directories: string[] = [];

function archiveWithResult(
	contextKey: string,
	storage: FileAgentStorage,
	retire: Parameters<typeof expireArchivedAgent>[2],
) {
	return expireArchivedAgent(contextKey, storage, retire);
}

afterEach(() => {
	for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

async function fixture(
	kind: "ephemeral" | "persistent" = "ephemeral",
	owner: "startup" | "standalone" | false = "startup",
	attach = true,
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

	if (attach)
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
	else if (owner === "standalone")
		storage.setProvisioning(resolveSessionKey(`agent-${crypto.randomUUID()}`).key, serverUrl, {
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

	const result = await archiveWithResult(
		contextKey,
		storage,
		async (_storage, _serverUrl, target, _profileId, assertCurrent) => {
			called++;
			expect(target).toBe(agentId);
			assertCurrent?.();

			return { retired: true };
		},
	);

	expect(result?.status).toBe("confirmed");
	expect(called).toBe(1);
	expect(await storage.getAgentConnection(agentId)).toBeNull();
});

test("archiving during startup retires the selected runtime before attachment", async () => {
	const { storage, contextKey, agentId } = await fixture("ephemeral", "startup", false);
	let called = false;

	const result = await archiveWithResult(contextKey, storage, async (_storage, _serverUrl, target) => {
		called = true;
		expect(target).toBe(agentId);

		return { retired: true };
	});

	expect(result?.status).toBe("confirmed");
	expect(called).toBe(true);
	expect(await storage.getAgentConnection(agentId)).toBeNull();
});

test("archiving leaves a standalone runtime selected before attachment active", async () => {
	const { storage, contextKey, agentId } = await fixture("ephemeral", "standalone", false);
	let called = false;

	const result = await archiveWithResult(contextKey, storage, async () => {
		called = true;

		return { retired: true };
	});

	expect(result).toBeUndefined();
	expect(called).toBe(false);
	expect(await storage.getAgentConnection(agentId)).not.toBeNull();
});

test("legacy attachments without kind use the owned identity's lifecycle", async () => {
	const { storage, contextKey } = await fixture();
	const attachment = storage.getNativeAttachment(contextKey)!;
	storage.setNativeAttachment({
		...attachment,
		identity: { ...attachment.identity, kind: undefined },
	});
	let revoked = false;

	await archiveWithResult(contextKey, storage, async () => {
		revoked = true;

		return { retired: true };
	});

	expect(revoked).toBe(true);
});

test("archiving keeps an agent promoted to persistent on the server", async () => {
	const { storage, contextKey, agentId } = await fixture("ephemeral");
	let checked = false;

	const result = await archiveWithResult(contextKey, storage, async () => {
		checked = true;

		return { retired: false };
	});

	expect(result).toBeUndefined();
	expect(checked).toBe(true);
	expect(await storage.getAgentConnection(agentId)).not.toBeNull();
});

test("archiving retires an agent demoted to ephemeral on the server", async () => {
	const { storage, contextKey } = await fixture("persistent");
	let revoked = false;

	const result = await archiveWithResult(contextKey, storage, async () => {
		revoked = true;

		return { retired: true };
	});

	expect(result?.status).toBe("confirmed");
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

	await archiveWithResult(contextKey, storage, async () => {
		revoked = true;

		return { retired: true };
	});

	expect(revoked).toBe(true);
});

test("an archive leaves persistent and borrowed runtimes active", async () => {
	for (const [kind, owner] of [
		["persistent", "startup"],
		["ephemeral", "standalone"],
	] as const) {
		const { storage, contextKey, agentId } = await fixture(kind, owner);
		let called = false;

		expect(
			await archiveWithResult(contextKey, storage, async () => {
				called = true;

				return { retired: kind === "ephemeral" };
			}),
		).toBeUndefined();
		expect(called).toBe(owner === "startup");
		expect(await storage.getAgentConnection(agentId)).not.toBeNull();
	}
});

test("a changed assignment cannot revoke the old runtime", async () => {
	const { storage, contextKey } = await fixture();
	await expect(
		archiveWithResult(contextKey, storage, async (_storage, _serverUrl, _agentId, _profileId, assertCurrent) => {
			const attachment = storage.getNativeAttachment(contextKey)!;
			storage.setNativeAttachment({
				...attachment,
				identity: { ...attachment.identity, agentId: crypto.randomUUID() },
			});
			assertCurrent?.();

			return { retired: true };
		}),
	).rejects.toThrow("assignment changed");
});

test("an ended session expires its own runtime and keeps credentials for a resume", async () => {
	const { storage, contextKey, agentId } = await fixture();
	let called = 0;

	const expired = await expireEndedAgent(
		contextKey,
		storage.getNativeAttachment(contextKey)!.connection.generation,
		storage,
		async (_storage, _serverUrl, target, _profileId, assertCurrent) => {
			called++;
			expect(target).toBe(agentId);
			assertCurrent();

			return { expired: true };
		},
	);

	expect(expired).toBe(true);
	expect(called).toBe(1);
	expect(await storage.getAgentConnection(agentId)).not.toBeNull();
	expect(storage.getNativeAttachment(contextKey)?.identity.agentId).toBe(agentId);
});

test("an ended session leaves a standalone runtime selected into it active", async () => {
	const { storage, contextKey } = await fixture("ephemeral", "standalone");
	let called = false;

	const expired = await expireEndedAgent(contextKey, null, storage, async () => {
		called = true;

		return { expired: true };
	});

	expect(expired).toBe(false);
	expect(called).toBe(false);
});

test("an ended session keeps a runtime that a resume attached again", async () => {
	const { storage, contextKey } = await fixture();
	const ended = storage.getNativeAttachment(contextKey)!;
	storage.setNativeAttachment({ ...ended, connection: { ...ended.connection, generation: crypto.randomUUID() } });
	let called = false;

	await expect(
		expireEndedAgent(contextKey, ended.connection.generation, storage, async () => {
			called = true;

			return { expired: true };
		}),
	).rejects.toThrow("assignment changed");
	expect(called).toBe(false);
});
