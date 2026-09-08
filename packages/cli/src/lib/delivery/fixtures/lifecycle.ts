import { afterEach, expect } from "bun:test";
import { generateKeypair } from "@auth/agent";
import { FileAgentStorage } from "../../agent-storage";
import { setAssignmentReadOnly } from "../../session-auth";
import { SESSION_COMMAND_BUDGET_MS } from "../constants";
import type { ReceiverRow } from "../types";
import { fixture } from "./journal";

const keys = [
	"YELLO_CONFIG_DIR",
	"YELLO_SERVER_URL",
	"CODEX_HOME",
	"CODEX_THREAD_ID",
	"CLAUDE_CODE_SESSION_ID",
	"CLAUDE_PID",
	"YELLO_AGENT_SESSION",
] as const;
const original = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
afterEach(() => {
	for (const key of keys) {
		if (original[key] === undefined) delete process.env[key];
		else process.env[key] = original[key];
	}
	setAssignmentReadOnly(false);
});

export function lifecycleFixture(context = "codex:one", serverUrl = "https://yello.test") {
	const f = fixture();
	for (const key of keys) delete process.env[key];
	process.env.YELLO_CONFIG_DIR = f.configDir;
	process.env.YELLO_SERVER_URL = serverUrl;
	process.env.CODEX_HOME = `${f.configDir}/codex`;
	const [harness, ...parts] = context.split(":");
	process.env[
		harness === "codex" ? "CODEX_THREAD_ID" : harness === "claude" ? "CLAUDE_CODE_SESSION_ID" : "YELLO_AGENT_SESSION"
	] = parts.join(":");
	return { ...f, storage: new FileAgentStorage(), context, serverUrl };
}

export async function authorize(
	storage: FileAgentStorage,
	handle = "owner/agent",
	identityId = "identity-a",
	runtimeId = "runtime-a",
	serverUrl = "https://yello.test",
) {
	storage.setIdentity(handle, runtimeId, serverUrl, { profileId: identityId, kind: "ephemeral" });
	await storage.setAgentConnection(runtimeId, {
		agentId: runtimeId,
		hostId: "host",
		providerName: "Yello",
		issuer: `${serverUrl}/api/auth`,
		mode: "delegated",
		agentKeypair: await generateKeypair(),
		createdAt: Date.now(),
		capabilityGrants: [],
	});
}

const ownerPollMs = 10;

export async function spawnEndpointOwner(configDir: string, receiver: ReceiverRow, role: "worker" | "channel") {
	const child = Bun.spawn(
		[
			process.execPath,
			"-e",
			`
  import { DeliveryDatabase } from ${JSON.stringify(`${import.meta.dir}/../database.ts`)};
  import { Journal } from ${JSON.stringify(`${import.meta.dir}/../journal.ts`)};
  const database = DeliveryDatabase.open({ mode: "write", configDir: ${JSON.stringify(configDir)} });
  const journal = new Journal(database);
  const deadline = () => performance.now() + ${SESSION_COMMAND_BUDGET_MS};
  const lock = journal.acquireEndpoint(${JSON.stringify(receiver.id)}, ${JSON.stringify(receiver.assignment_revision)}, ${JSON.stringify(role === "worker" ? "worker" : "maintenance")}, Date.now(), deadline());
  process.on("SIGTERM", () => process.stdout.write("term\\n"));
  setInterval(() => {
   if (${JSON.stringify(role)} === "channel" && journal.assignment(${JSON.stringify(receiver.context_key)}, deadline()).state === "transitioning") {
    journal.releaseEndpoint(lock.receiver.endpoint_key, lock.owner, deadline());
    database.close();
    process.stdout.write("released\\n");
    process.exit(0);
   }
  }, ${ownerPollMs});
  process.stdout.write("ready\\n");
 `,
		],
		{ stdout: "pipe", stderr: "pipe" },
	);
	const reader = child.stdout.getReader();
	expect(new TextDecoder().decode((await reader.read()).value)).toBe("ready\n");
	reader.releaseLock();
	return child;
}
