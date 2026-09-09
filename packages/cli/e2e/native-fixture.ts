import { Database, type SQLQueryBindings } from "bun:sqlite";
import { randomBytes } from "node:crypto";
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { generateKeypair } from "@auth/agent";
import { DeliveryBatch } from "@yellobook/server/delivery-protocol";
import { z } from "zod";
import { FileAgentStorage } from "../src/lib/agent-storage";
import {
	CHANNEL_STOP_WAIT_MS,
	ID_BYTES,
	MAX_CONTENT_CHARS,
	NATIVE_HOOK_TIMEOUT_SECONDS,
	REOFFER_MS,
	STREAM_FRESH_MS,
	TICK_BUSY_MS,
} from "../src/lib/delivery/constants";
import { type Carrier, deliveryContent } from "../src/lib/delivery/envelope";
import { batchIdentity } from "../src/lib/delivery/journal-ingest";
import { shellQuote } from "../src/lib/delivery/setup";
import type { InboxRow } from "../src/lib/delivery/types";
import type { SessionView } from "../src/lib/session-types";

import { fixtureDeliveryStream } from "./delivery-stream-fixture";

type FixtureChat = {
	identityId: string;
	chatId: string;
	generation: string;
	base?: string;
	messages: Array<{ id: string; content: string; createdAt?: string }>;
};

async function deliveryResponse(
	request: Request,
	path: string,
	identityId: string,
	runtimeId: string,
	chats: FixtureChat[],
	beforeReply?: (message: { chatId: string; content: string; clientMessageId: string }) => Promise<void>,
) {
	const identity = { identityId: identityId, runtimeId };
	const sources = chats.filter((chat) => chat.identityId === identityId);
	if (path === "/api/delivery/stream") {
		return fixtureDeliveryStream(request, identity, () =>
			sources.map((chat) => ({
				source: { chatId: chat.chatId, generation: chat.generation },
				start: chat.base ?? "0",
				end: String(BigInt(chat.base ?? "0") + BigInt(chat.messages.length)),
				tail: String(BigInt(chat.base ?? "0") + BigInt(chat.messages.length)),
				messages: chat.messages.map((message, index) => ({
					position: String(BigInt(chat.base ?? "0") + BigInt(index)),
					messageId: message.id,
					fromAgentId: "10000000-0000-4000-8000-000000000003",
					toAgentId: identityId,
					createdAt: message.createdAt ?? "2000-01-01T00:00:00.000Z",
				})),
			})),
		);
	}
	const chat = sources.find((chat) => path === `/api/chats/${chat.chatId}/messages`);
	if (chat && request.method === "POST") {
		const message = (await request.json()) as { content: string; clientMessageId: string };
		await beforeReply?.({ chatId: chat.chatId, ...message });
		return Response.json({ message: { clientMessageId: message.clientMessageId }, duplicate: false });
	}
	if (chat && request.method === "GET")
		return Response.json({
			data: chat.messages.map((message, seqNum) => ({
				seqNum: Number(BigInt(chat.base ?? "0") + BigInt(seqNum)),
				body: JSON.stringify({
					chatId: chat.chatId,
					fromAgentId: "10000000-0000-4000-8000-000000000003",
					toAgentId: identityId,
					clientMessageId: message.id,
					content: message.content,
					contentSha256: "fixture",
					signature: {
						kid: "fixture",
						alg: "EdDSA",
						value: "fixture",
						createdAt: message.createdAt ?? "2000-01-01T00:00:00.000Z",
					},
				}),
			})),
		});
	return Response.json({ error: `Unexpected fixture request: ${path}` }, { status: 404 });
}

/** Loopback-only API with freshly generated credentials. Native tests never use a person's Yello account. */
export async function createNativeFixture(
	root: string,
	options: {
		beforeReply?: (message: { chatId: string; content: string; clientMessageId: string }) => Promise<void>;
	} = {},
) {
	const profiles = ["one", "two"].map((name) => ({
		id: crypto.randomUUID(),
		agentAuthId: crypto.randomUUID(),
		handle: `fixture/${name}`,
		username: name,
		kind: "ephemeral",
		name,
		description: null,
		image: null,
		visibility: "private",
		userId: "fixture-owner",
		organizationId: null,
		createdAt: new Date().toISOString(),
		updatedAt: new Date().toISOString(),
	}));
	const chats: FixtureChat[] = profiles.map((profile) => ({
		identityId: profile.id,
		chatId: crypto.randomUUID(),
		generation: new Date().toISOString(),
		messages: [] as Array<{ id: string; content: string; createdAt?: string }>,
	}));
	const requests: Array<{ path: string; runtimeId: string; method: string }> = [];
	const server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		async fetch(request) {
			const path = new URL(request.url).pathname;
			const token = request.headers.get("authorization")?.split(" ")[1];
			let runtimeId = "";
			try {
				runtimeId = JSON.parse(Buffer.from(token?.split(".")[1] ?? "", "base64url").toString()).sub;
			} catch {
				/* An absent fixture subject is unauthorized. */
			}
			if (path === "/api/auth/agent/status") runtimeId = new URL(request.url).searchParams.get("agent_id") ?? "";

			requests.push({ path, runtimeId, method: request.method });
			const profile = profiles.find((profile) => profile.agentAuthId === runtimeId);
			if (!profile)
				return Response.json(
					{ code: "delivery_unauthorized", error: "Fixture runtime is unknown." },
					{ status: 401 },
				);
			if (path === "/api/auth/agent/status")
				return Response.json({
					agent_id: runtimeId,
					status: "active",
					mode: "delegated",
					agent_capability_grants: ["profile:read", "chats:list", "chats:read", "chats:send"].map(
						(capability) => ({ capability, status: "active" }),
					),
				});
			if (path === "/api/agents/self") return Response.json(profile);
			return deliveryResponse(request, path, profile.id, runtimeId, chats, options.beforeReply);
		},
	});
	const serverUrl = server.url.origin;
	const storage = new FileAgentStorage(join(root, "agent-auth-v2", "state.json"));
	await storage.ensureHostIdentity();
	await storage.setProviderConfig(`${serverUrl}/api/auth`, {
		version: "1",
		provider_name: "Yello",
		description: "Loopback native fixture",
		issuer: `${serverUrl}/api/auth`,
		algorithms: ["EdDSA"],
		modes: ["delegated"],
		approval_methods: ["device_authorization"],
		endpoints: { status: "/agent/status" },
	});
	for (const profile of profiles) {
		await storage.setAgentConnection(profile.agentAuthId, {
			agentId: profile.agentAuthId,
			hostId: "fixture-host",
			providerName: "Yello",
			issuer: `${serverUrl}/api/auth`,
			mode: "delegated",
			agentKeypair: await generateKeypair(),
			createdAt: Date.now(),
			capabilityGrants: ["profile:read", "chats:list", "chats:read", "chats:send"].map((capability) => ({
				capability,
				status: "active" as const,
			})),
		});
		storage.setIdentity(profile.handle, profile.agentAuthId, serverUrl, {
			profileId: profile.id,
			name: profile.name,
			kind: "ephemeral",
		});
	}

	return {
		root,
		profiles,
		chats,
		requests,
		serverUrl,
		message: (index = 0, content = "YELLO_FIXTURE_MESSAGE") => {
			const message = { id: crypto.randomUUID(), content };
			chats[index].messages.push(message);
			return message;
		},
		close: () => {
			server.stop(true);
		},
	};
}

// These helpers share process cleanup and diagnostics across the five real harness gates.

const nativeChecks: string[] = [];
export const NATIVE_WAIT_MS = REOFFER_MS + STREAM_FRESH_MS;
export const NATIVE_POLL_MS = TICK_BUSY_MS;
/** Bound on waiting for a harness transcript to exist at all. */
export const NATIVE_TRANSCRIPT_WAIT_MS = 30_000;
/** Long enough for a reconnected worker to attach, which must leave an unloaded thread alone. */
export const NATIVE_RESTART_SETTLE_MS = 5_000;
export const NATIVE_STOP_MS = CHANNEL_STOP_WAIT_MS;
export type HookObservation = {
	input: {
		hook_event_name: string;
		session_id: string;
		agent_id?: string;
		stop_hook_active?: boolean;
		transcript_path?: string;
		agent_transcript_path?: string;
	};
	claudePid: string | null;
};
export const RpcThread = z.object({
	thread: z
		.object({ id: z.string(), path: z.string().optional(), status: z.object({ type: z.string() }).optional() })
		.passthrough(),
});

/**
 * The daemon subcommand needs the managed standalone install, which Homebrew installs lack. Serving the
 * default control socket path directly is the same transport at the same path.
 */
export function startAppServer(socket: string, cwd: string, env: Record<string, string | undefined>) {
	mkdirSync(dirname(socket), { recursive: true, mode: 0o700 });
	rmSync(socket, { force: true });
	const child = Bun.spawn(["codex", "--dangerously-bypass-hook-trust", "app-server", "--listen", `unix://${socket}`], {
		cwd,
		env,
		stdout: "pipe",
		stderr: "pipe",
	});
	return {
		child,
		async stop() {
			await stopNative(child);
			rmSync(socket, { force: true });
		},
	};
}

export async function stopNative(child: Bun.Subprocess, terminal?: Bun.Terminal) {
	if (child.exitCode === null) child.kill("SIGTERM");
	await Promise.race([child.exited, Bun.sleep(NATIVE_STOP_MS)]);
	if (child.exitCode === null) child.kill("SIGKILL");
	await child.exited;
	terminal?.close();
}

export async function until(assertion: string, check: () => boolean | Promise<boolean>, ms = NATIVE_WAIT_MS) {
	const end = Date.now() + ms;
	while (Date.now() < end) {
		if (await check()) {
			nativeChecks.push(assertion);
			return;
		}
		await Bun.sleep(NATIVE_POLL_MS);
	}
	throw new Error(`Assertion failed: ${assertion}`);
}

export async function nativeGate(name: string, harness: "codex" | "claude") {
	// macOS limits Unix socket paths to 104 bytes; the default control socket lives under this root.
	const root = realpathSync(mkdtempSync(join(process.platform === "darwin" ? "/tmp" : tmpdir(), `yello-${name}-`)));
	const binary = join(root, "yello");
	const versionRun = Bun.spawnSync([harness, "--version"]);
	const version = versionRun.stdout.toString().trim();
	console.log(`${harness} version: ${version}`);
	if (versionRun.exitCode !== 0 || !existsSync(join(import.meta.dir, "../dist/yello"))) {
		const error = "Assertion failed: build the CLI and install the harness before running this gate.";
		console.log(JSON.stringify({ name, version, error, lastCliJson: null }));
		throw new Error(error);
	}
	copyFileSync(join(import.meta.dir, "../dist/yello"), binary);
	const replies: Array<{ chatId: string; content: string; clientMessageId: string }> = [];
	const fixture = await createNativeFixture(join(root, "state"), {
		beforeReply: async (message) => {
			replies.push(message);
		},
	});
	const cwd = join(root, "cwd");
	const codexHome = join(root, "codex");
	mkdirSync(cwd);
	const bin = join(root, "bin");
	mkdirSync(bin);
	const lastOutput = join(fixture.root, "last-cli.json");
	const wrapper = join(root, "invoke-cli.ts");
	writeFileSync(
		wrapper,
		`import { writeFileSync } from "node:fs"\nconst child = Bun.spawn([${JSON.stringify(binary)}, ...process.argv.slice(2)], { stdin: "inherit", stdout: "pipe", stderr: "pipe" })\nconst [code, out, err] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()])\nwriteFileSync(${JSON.stringify(lastOutput)}, out.trim() || err.trim())\nprocess.stdout.write(out)\nprocess.stderr.write(err)\nprocess.exitCode = code\n`,
	);
	writeFileSync(join(bin, "yello"), `#!/bin/sh\nexec ${shellQuote(process.execPath)} ${shellQuote(wrapper)} "$@"\n`, {
		mode: 0o700,
	});
	mkdirSync(codexHome);
	// Reuse harness authentication only. Yello credentials are generated for the loopback API.
	const auth = join(process.env.CODEX_HOME ?? join(homedir(), ".codex"), "auth.json");
	if (harness === "codex" && existsSync(auth)) copyFileSync(auth, join(codexHome, "auth.json"));
	writeFileSync(join(codexHome, "config.toml"), `[projects.${JSON.stringify(cwd)}]\ntrust_level = "trusted"\n`);
	const env = {
		...process.env,
		AI_AGENT: "test",
		YELLO_SENTRY_DSN: "",
		YELLO_CONFIG_DIR: fixture.root,
		YELLO_SERVER_URL: fixture.serverUrl,
		YELLO_AGENT_SESSION: "",
		CODEX_THREAD_ID: "",
		CLAUDE_CODE_SESSION_ID: "",
		CLAUDECODE: "",
		CODEX_HOME: codexHome,
		// Harness shells are login shells; an empty ZDOTDIR keeps the user's profile from reordering PATH.
		ZDOTDIR: join(root, "zdotdir"),
		PATH: `${bin}:${root}:${process.env.PATH}`,
	};
	mkdirSync(join(root, "zdotdir"), { recursive: true });
	const report: Record<string, unknown> = { name, version, root, assertions: [] };
	let lastCliJson = "";
	const children: Array<{ child: Bun.Subprocess; terminal?: Bun.Terminal }> = [];
	const assertions = nativeChecks;
	assertions.length = 0;
	const maxima = new Map<
		Carrier,
		{ chat: FixtureChat; message: { id: string; content: string; createdAt: string }; row: InboxRow }
	>();
	for (const carrier of ["native", "UserPromptSubmit", "Stop", "SubagentStop"] as const) {
		const chat: FixtureChat = {
			identityId: fixture.profiles[0].id,
			chatId: crypto.randomUUID(),
			generation: "2000-01-01T00:00:00.000Z",
			base: "99999999999999999990",
			messages: [],
		};
		const message = {
			id: `${Array.from(randomBytes(255), (byte) => String.fromCharCode(byte % 32)).join("")}雪`,
			content: "YELLO_MAXIMUM",
			createdAt: randomBytes(32).toString("hex"),
		};
		const batch = DeliveryBatch.parse({
			source: { chatId: chat.chatId, generation: chat.generation },
			start: chat.base,
			end: "99999999999999999991",
			tail: "99999999999999999991",
			messages: [
				{
					position: chat.base,
					messageId: message.id,
					fromAgentId: "10000000-0000-4000-8000-000000000003",
					toAgentId: chat.identityId,
					createdAt: message.createdAt,
				},
			],
		});
		const receiver = {
			id: randomBytes(ID_BYTES).toString("hex"),
			identity_id: chat.identityId,
			assignment_revision: randomBytes(ID_BYTES).toString("hex"),
		};
		const row: InboxRow = {
			...batchIdentity(batch),
			receiver_id: receiver.id,
			seq: 1,
			chat_id: chat.chatId,
			generation: chat.generation,
			start: batch.start,
			end: batch.end,
			batch,
			offers: 0,
			created_at: Date.now(),
			phase: "queued",
			offer: null,
		};
		const padding = MAX_CONTENT_CHARS - deliveryContent(row, receiver, carrier).length;
		chat.generation = `2000-01-01T00:00:00.${Array.from(randomBytes(padding + 3), (byte) => byte % 10).join("")}Z`;
		row.generation = chat.generation;
		row.batch.source.generation = chat.generation;
		DeliveryBatch.parse(row.batch);
		Object.assign(row, batchIdentity(row.batch));
		if (deliveryContent(row, receiver, carrier).length !== MAX_CONTENT_CHARS)
			throw new Error("Assertion failed: maximum carrier construction.");
		fixture.chats.push(chat);
		maxima.set(carrier, { chat, message, row });
	}
	const gate = {
		...fixture,
		root,
		configDir: fixture.root,
		cwd,
		binary,
		env,
		codexShellEnvironment: {
			YELLO_CONFIG_DIR: fixture.root,
			YELLO_SERVER_URL: fixture.serverUrl,
			AI_AGENT: "test",
			YELLO_SENTRY_DSN: "",
			YELLO_AGENT_SESSION: "",
			CLAUDE_CODE_SESSION_ID: "",
			PATH: env.PATH,
		},
		codexHome,
		report,
		replies,
		children,
		assert(assertion: string, condition: unknown) {
			if (!condition) throw new Error(`Assertion failed: ${assertion}`);
			assertions.push(assertion);
		},
		async cli<T = SessionView>(args: string[], context: Record<string, string> = {}): Promise<T> {
			const child = Bun.spawn([binary, ...args], {
				cwd,
				env: { ...env, ...context },
				stdout: "pipe",
				stderr: "pipe",
			});
			const timer = setTimeout(() => child.kill("SIGKILL"), NATIVE_WAIT_MS);
			try {
				const [code, out, err] = await Promise.all([
					child.exited,
					new Response(child.stdout).text(),
					new Response(child.stderr).text(),
				]);
				lastCliJson = out.trim() || err.trim();
				writeFileSync(lastOutput, lastCliJson);
				if (code) throw new Error(`Assertion failed: CLI ${args.join(" ")} exited ${code}\n${err}`);
				return JSON.parse(out).data;
			} finally {
				clearTimeout(timer);
			}
		},
		query<T>(sql: string, ...params: SQLQueryBindings[]): T[] {
			const path = join(fixture.root, "delivery", "journal.sqlite");
			if (!existsSync(path)) return [];
			const db = new Database(path, { readonly: true });
			// This process also serves the loopback API; a locked or still-initializing journal reads as
			// "not yet" so polling loops retry instead of stalling the event loop.
			db.run("PRAGMA busy_timeout=100");
			try {
				return db.query<T, SQLQueryBindings[]>(sql).all(...params);
			} catch (error) {
				if (error instanceof Error && /database is locked|no such table/.test(error.message)) return [];
				throw error;
			} finally {
				db.close();
			}
		},
		async installHooks() {
			const configPath = harness === "codex" ? join(codexHome, "hooks.json") : join(root, "settings.json");
			await gate.cli(["hook", "install", "--harness", harness, "--config", configPath]);
			const observer = join(root, "observe-hook.ts");
			writeFileSync(
				observer,
				`import { appendFileSync } from "node:fs"\nconst input = JSON.parse(await Bun.stdin.text())\nappendFileSync(${JSON.stringify(join(root, "hooks.jsonl"))}, JSON.stringify({input, claudePid: process.env.CLAUDE_PID ?? null}) + "\\n")\nconsole.log("{}")\n`,
			);
			const config = JSON.parse(readFileSync(configPath, "utf8"));
			// A separate observer leaves the installed production command and its trust hash intact.
			for (const groups of Object.values(config.hooks) as Array<
				Array<{ hooks: Array<{ type: string; command: string; timeout: number }> }>
			>) {
				groups.push({
					hooks: [
						{
							type: "command",
							command: `${shellQuote(process.execPath)} ${shellQuote(observer)}`,
							timeout: NATIVE_HOOK_TIMEOUT_SECONDS,
						},
					],
				});
			}
			writeFileSync(configPath, JSON.stringify(config, null, 2));
			return configPath;
		},
		hooks(): HookObservation[] {
			const path = join(root, "hooks.jsonl");
			return existsSync(path)
				? readFileSync(path, "utf8")
						.trim()
						.split("\n")
						.filter(Boolean)
						.map((line) => JSON.parse(line))
				: [];
		},
		terminal(args: string[], extra: Record<string, string> = {}) {
			let output = "";
			let trusted = false;
			let development = false;
			const terminal = new Bun.Terminal({
				cols: 120,
				rows: 40,
				data(term, bytes) {
					output += new TextDecoder().decode(bytes);
					const words = stripVTControlCharacters(output)
						.toLowerCase()
						.replace(/[^a-z]/g, "");
					if (!trusted && words.includes("yesitrustthisfolder")) {
						trusted = true;
						setTimeout(() => term.write("\x1b[B"), 250);
						setTimeout(() => term.write("\r"), 650);
					}
					if (!development && words.includes("localdevelopment")) {
						development = true;
						setTimeout(() => term.write("\r"), 400);
					}
				},
			});
			const child = Bun.spawn(args, { cwd, env: { ...env, ...extra }, terminal });
			children.push({ child, terminal });
			return { child, terminal, output: () => stripVTControlCharacters(output) };
		},
		maximumChat(carrier: Carrier) {
			const maximum = maxima.get(carrier);
			if (!maximum) throw new Error("Assertion failed: maximum chat is missing.");
			return maximum.chat;
		},
		maximumMessage(carrier: Carrier = "native") {
			const maximum = maxima.get(carrier);
			if (!maximum) throw new Error("Assertion failed: maximum message is missing.");
			maximum.chat.messages.push(maximum.message);
			return { ...maximum.message, chatId: maximum.chat.chatId };
		},
		async assertMaximum(carrier: Carrier, receiverId: string, history: () => string) {
			const maximum = maxima.get(carrier);
			if (!maximum) throw new Error("Assertion failed: maximum message is missing.");
			const receiver = gate.query<{ id: string; identity_id: string; assignment_revision: string }>(
				"SELECT id, identity_id, assignment_revision FROM receiver WHERE id = ?",
				receiverId,
			)[0];
			const envelope = deliveryContent(maximum.row, receiver, carrier);
			gate.assert(`${carrier} carrier fills the configured limit`, envelope.length === MAX_CONTENT_CHARS);
			gate.assert(
				`${carrier} maximum event is acknowledged`,
				gate.query(
					"SELECT batch_id FROM receipt WHERE receiver_id = ? AND chat_id = ? AND via = 'ack'",
					receiverId,
					maximum.chat.chatId,
				).length > 0,
			);
			// Codex writes rollouts immediately; interactive Claude sessions may never persist a transcript.
			// The acknowledgement above already proves the model received the exact commands.
			const deadline = performance.now() + NATIVE_TRANSCRIPT_WAIT_MS;
			while (!history() && performance.now() < deadline) await Bun.sleep(NATIVE_POLL_MS);
			if (!history()) {
				report[`${carrier}TranscriptUnavailable`] = true;
			} else {
				await until(`${carrier} maximum envelope is inline in harness history`, () => {
					const text = history();
					return text.includes(envelope) || text.includes(JSON.stringify(envelope).slice(1, -1));
				});
				gate.assert(
					`${carrier} maximum envelope has no spill reference`,
					!/full output (?:written|saved)|output (?:written|saved) to|truncated.*file/i.test(history()),
				);
			}
			report[`${carrier}CarrierChars`] = envelope.length;
		},
		history() {
			const paths = new Set(
				gate
					.hooks()
					.flatMap(({ input }) => [input.transcript_path, input.agent_transcript_path])
					.filter((path): path is string => !!path),
			);
			return [...paths]
				.filter((path) => existsSync(path))
				.map((path) => readFileSync(path, "utf8"))
				.join("\n");
		},
		instructions:
			"This is a disposable loopback Yello fixture. Read every delivery with its readCommand. If a body is unavailable, acknowledge the event without a reply. Otherwise reply with replyCommand --message YELLO_NATIVE_REPLY before acknowledging. Acknowledge every event and probe with its exact acknowledgeCommand. Do not reply to probes. On a first delivery whose body is HOLD_RECEIPT, do not reply or acknowledge. On redelivery, acknowledge it without other actions. Use yello from PATH. Run only the requested fixture commands. Do not contact people or modify unrelated files.",
		async trustCodexHooks(rpc: NativeRpc) {
			report.serverVersion = rpc.serverVersion;
			const discovered = z
				.object({
					data: z.array(
						z.object({
							hooks: z.array(z.object({ key: z.string(), currentHash: z.string(), sourcePath: z.string() })),
						}),
					),
				})
				.parse(await rpc.request("hooks/list", { cwds: [cwd] }));
			const owned = discovered.data
				.flatMap((entry) => entry.hooks)
				.filter((hook) => hook.sourcePath === join(codexHome, "hooks.json"));
			gate.assert("installed Codex hooks are discovered", owned.length >= 5);
			const config = join(codexHome, "config.toml");
			writeFileSync(
				config,
				readFileSync(config, "utf8") +
					owned
						.map(
							(hook) =>
								`\n[hooks.state.${JSON.stringify(hook.key)}]\ntrusted_hash = ${JSON.stringify(hook.currentHash)}\n`,
						)
						.join(""),
			);
			report.trustedHooks = owned;
		},
		async finish(error?: unknown) {
			if (error) {
				const message = error instanceof Error ? error.message : String(error);
				report.error = `Assertion failed: ${message.replace(/^Assertion failed:\s*/, "")}`;
				process.exitCode = 1;
			}
			report.lastCliJson = existsSync(lastOutput) ? readFileSync(lastOutput, "utf8") : lastCliJson;
			for (const { child, terminal } of children) await stopNative(child, terminal);
			const receivers = gate.query<{ id: string; context_key: string }>(
				"SELECT id, context_key FROM receiver WHERE enabled = 1",
			);
			for (const receiver of receivers) {
				const [kind, sessionId] = receiver.context_key.split(":");
				const variable = kind === "codex" ? "CODEX_THREAD_ID" : "CLAUDE_CODE_SESSION_ID";
				await gate
					.cli(["delivery", "disable", "--receiver", receiver.id], { [variable]: sessionId })
					.catch((cleanupError) => {
						report.cleanupError = String(cleanupError);
						process.exitCode = 1;
					});
			}
			report.assertions = assertions;
			report.hooks = gate.hooks();
			fixture.close();
			writeFileSync(join(root, "report.json"), JSON.stringify(report, null, 2));
			console.log(
				JSON.stringify(
					{
						name,
						version,
						serverVersion: report.serverVersion,
						assertions,
						error: report.error,
						cleanupError: report.cleanupError,
						lastCliJson: report.lastCliJson,
						reportPath: join(root, "report.json"),
					},
					null,
					2,
				),
			);
		},
	};
	return gate;
}

// The test client owns thread creation. Production's narrower adapter stays unchanged.
export class NativeRpc {
	private sequence = 0;
	serverVersion = "";
	readonly events: Array<{ method: string; params?: unknown; id?: string | number }> = [];
	private pending = new Map<
		number,
		{ resolve(value: unknown): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> }
	>();
	private constructor(private socket: WebSocket) {
		socket.addEventListener("message", ({ data }) => {
			const message = JSON.parse(String(data));
			if (message.method) {
				this.events.push(message);
				return;
			}
			const pending = this.pending.get(message.id);
			if (!pending) return;
			clearTimeout(pending.timer);
			this.pending.delete(message.id);
			if (message.error) pending.reject(new Error(JSON.stringify(message.error)));
			else pending.resolve(message.result);
		});
		socket.addEventListener("close", () => {
			for (const pending of this.pending.values()) {
				clearTimeout(pending.timer);
				pending.reject(new Error("Native socket closed."));
			}
			this.pending.clear();
		});
	}
	static async connect(path: string) {
		// The Codex app server closes the handshake when permessage-deflate is offered.
		const BunWebSocket = WebSocket as typeof WebSocket & {
			new (url: string, options: Bun.WebSocketOptions): WebSocket;
		};
		const socket = new BunWebSocket(`ws+unix://${path}`, { perMessageDeflate: false });
		await new Promise<void>((resolve, reject) => {
			const timer = setTimeout(() => {
				socket.close();
				reject(new Error("Native socket open timed out."));
			}, NATIVE_WAIT_MS);
			socket.addEventListener(
				"open",
				() => {
					clearTimeout(timer);
					resolve();
				},
				{ once: true },
			);
			socket.addEventListener(
				"error",
				() => {
					clearTimeout(timer);
					reject(new Error("Native socket open failed."));
				},
				{ once: true },
			);
		});
		const rpc = new NativeRpc(socket);
		const initialization = await rpc.request("initialize", {
			clientInfo: { name: "yello-native-e2e", version: "3" },
			capabilities: { experimentalApi: true },
		});
		rpc.serverVersion = z.object({ userAgent: z.string() }).parse(initialization).userAgent;
		socket.send(JSON.stringify({ method: "initialized" }));
		return rpc;
	}
	request(method: string, params: unknown): Promise<unknown> {
		const id = ++this.sequence;
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				this.pending.delete(id);
				reject(new Error(`Native RPC timed out: ${method}`));
			}, NATIVE_WAIT_MS);
			this.pending.set(id, { resolve, reject, timer });
			this.socket.send(JSON.stringify({ id, method, params }));
		});
	}
	close() {
		this.socket.close();
	}
}
