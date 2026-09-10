import { randomBytes } from "node:crypto";
import { chmod, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { isTransientError } from "@/lib/api";
import { CliError } from "@/lib/json-output";
import { type AgentRuntime, runtimeMeta } from "@/lib/runtime";
import { waitForStreamRetry as delay, streamRetryDelay } from "@/lib/stream-retry";
import { ClaudeAdapter } from "./claude";
import { CodexAdapter } from "./codex";
import { DeliveryCoordinator } from "./coordinator";
import { DeliveryFailure } from "./errors";
import { assertDeliveryIdentity, deliveryIdentity, guardDeliveryContext } from "./identity";
import { AcknowledgeBatchInput, ReadBatchInput } from "./schemas";
export type DeliveryRunOptions = {
	chat: string;
	via: string;
	context: string;
	"native-socket"?: string;
	"review-owner"?: string;
	"review-tail"?: string;
};
const Send = z.strictObject({ chat: z.string(), requestId: z.uuid(), content: z.string().trim().min(1).max(262144) });
function errorResponse(error: unknown) {
	if (error instanceof CliError)
		return Response.json(
			{ error: error.code, message: error.message, details: error.details },
			{ status: error.status ?? 409 },
		);
	return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 409 });
}
export function ipcHandler(coordinator: DeliveryCoordinator, token: string, runtime: AgentRuntime) {
	const actions: Record<string, (body: unknown) => unknown> = {
		"/status": () => ({ ...coordinator.status(), meta: runtimeMeta(runtime) }),
		"/ack": (body) => {
			const input = AcknowledgeBatchInput.parse(body);
			return coordinator.ack(input.batch, input.receipt, input.reply);
		},
		"/read": (body) => {
			const input = ReadBatchInput.parse(body);
			return coordinator.read(input.batch, input.receipt);
		},
		"/send": (body) => {
			const input = Send.parse(body);
			return coordinator.send(input.content, input.requestId);
		},
	};
	return async (request: Request) => {
		if (request.method !== "POST" || request.headers.get("authorization") !== `Bearer ${token}`)
			return new Response(null, { status: 403 });
		try {
			const action = new URL(request.url).pathname,
				handler = actions[action];
			if (!handler) return new Response(null, { status: 404 });
			const raw = await request.text();
			if (raw.length > 1048576) throw new Error("request_too_large");
			const { identity, payload: body } = JSON.parse(raw);
			if (action !== "/status") assertDeliveryIdentity(deliveryIdentity(runtime), identity);
			if (action !== "/status" && body.chat !== coordinator.chatId) throw new Error("wrong_chat");
			return Response.json(await handler(body));
		} catch (error) {
			return errorResponse(error);
		}
	};
}

async function receiveConnection(
	runtime: AgentRuntime,
	coordinator: DeliveryCoordinator,
	signal: AbortSignal,
	progress: () => void,
) {
	const peer = coordinator.inspection.peer;
	for await (const { entry } of runtime.api.stream(
		coordinator.chatId,
		{
			mode: "delivery",
			fromAgentId: peer.agentId,
			generation: peer.generation,
			position: coordinator.nextReadPosition,
		},
		signal,
	)) {
		while (!signal.aborted && !coordinator.accept(entry)) await delay(100, signal);
		if (signal.aborted) break;
		progress();
	}
}
export async function receive(
	runtime: AgentRuntime,
	coordinator: DeliveryCoordinator,
	signal: AbortSignal,
	wait = delay,
) {
	let failures = 0;
	while (!signal.aborted) {
		if (coordinator.blocked) {
			await delay(100, signal);
			continue;
		}
		let retryError: unknown;
		try {
			await receiveConnection(runtime, coordinator, signal, () => {
				failures = 0;
			});
		} catch (error) {
			if (signal.aborted) break;
			retryError = error;
			if (!isTransientError(error)) {
				coordinator.paused = true;
				process.stderr.write(`${String(error)}\n`);
			}
		}
		failures = retryError === undefined ? 0 : failures + 1;
		await wait(streamRetryDelay(retryError, failures), signal);
	}
}
export async function present(coordinator: DeliveryCoordinator, signal: AbortSignal, wait = delay) {
	let failures = 0;
	while (!signal.aborted) {
		let waitMs = 100;
		try {
			await coordinator.tick(signal);
			failures = 0;
		} catch (error) {
			if (signal.aborted) break;
			// tick performs readiness/ownership reads and native submission; append uncertainty is
			// handled by coordinator.write and must keep its separate pause semantics.
			if (
				!(error instanceof DeliveryFailure && error.disposition === "retry") &&
				!(error instanceof CliError && error.code === "request_timeout") &&
				!isTransientError(error)
			)
				coordinator.paused = true;
			else waitMs = streamRetryDelay(error, ++failures);
			process.stderr.write(`${String(error)}\n`);
		}
		await wait(waitMs, signal);
	}
}
function createAdapter(options: DeliveryRunOptions, getCoordinator: () => DeliveryCoordinator, stop: () => void) {
	if (options.via === "codex") {
		if (!options["native-socket"]) throw new CliError("Provide --native-socket for Codex.", "invalid_arguments");
		return CodexAdapter.forSocket(options.context, options["native-socket"], stop);
	}
	if (options.via !== "claude") throw new CliError("via must be codex or claude", "invalid_arguments");
	const validate = (chat: string) => {
		if (chat !== options.chat) throw new Error("wrong_chat");
		return getCoordinator();
	};
	return new ClaudeAdapter({
		read: async (input) => validate(input.chat).read(input.batch, input.receipt),
		acknowledge: async (input) => validate(input.chat).ack(input.batch, input.receipt, input.reply),
		closed: stop,
	});
}
export function currentCliArguments(executable = process.execPath, entrypoint = Bun.main) {
	return entrypoint.startsWith("/$bunfs/") ? [executable] : [executable, "--no-env-file", entrypoint];
}
export function currentCliCommand(executable = process.execPath, entrypoint = Bun.main) {
	const quote = (value: string) => "'" + value.replaceAll("'", "'\"'\"'") + "'";
	return currentCliArguments(executable, entrypoint).map(quote).join(" ");
}

export function assertNativeDeliveryPlatform(platform: NodeJS.Platform = process.platform) {
	if (platform === "win32")
		throw new CliError(
			"Native delivery requires macOS or Linux with Unix sockets. Run delivery in WSL on Windows.",
			"unsupported_platform",
		);
}

export async function runNativeDelivery(runtime: AgentRuntime, options: DeliveryRunOptions) {
	assertNativeDeliveryPlatform();
	const assertCurrent = guardDeliveryContext(runtime, options.via, options.context);
	assertCurrent();
	const inspection = await runtime.api.inspectDelivery(options.chat);
	if (
		(inspection.owner || inspection.tail !== "0" || options["review-owner"] || options["review-tail"]) &&
		(options["review-owner"] !== (inspection.owner?.ownerId ?? "unowned") ||
			options["review-tail"] !== inspection.tail)
	)
		throw new CliError(
			"Inspect recent operations and native context, then run with --review-owner and --review-tail matching the inspected owner ID and tail.",
			"startup_review_required",
			undefined,
			inspection,
		);
	const lifetime = new AbortController(),
		stop = () => lifetime.abort();
	let coordinator: DeliveryCoordinator | undefined;
	const adapter = createAdapter(
		options,
		() => {
			if (!coordinator) throw new Error("initializing");
			return coordinator;
		},
		stop,
	);
	const directory = await mkdtemp(join(tmpdir(), "yello-ipc-"));
	let server: ReturnType<typeof Bun.serve> | undefined;
	process.once("SIGINT", stop);
	process.once("SIGTERM", stop);
	try {
		if (adapter instanceof CodexAdapter) await adapter.attach();
		lifetime.signal.throwIfAborted();
		assertCurrent();
		const owner = await runtime.api.claimWriter(options.chat, {
			ownerId: crypto.randomUUID(),
			context: `${options.via}:${options.context}`,
			generation: inspection.own.generation,
			expectedOwnerId: inspection.owner?.ownerId ?? null,
			expectedPosition: inspection.tail,
			reviewed: true,
		});
		const socket = join(directory, "ipc.sock"),
			token = randomBytes(32).toString("hex");
		const quote = (value: string) => "'" + value.replaceAll("'", "'\"'\"'") + "'";
		const config = process.env.YELLO_CONFIG_DIR ? ` YELLO_CONFIG_DIR=${quote(process.env.YELLO_CONFIG_DIR)}` : "";
		const prefix = `YELLO_DELIVERY_SOCKET=${quote(socket)} YELLO_DELIVERY_TOKEN=${token} YELLO_SERVER_URL=${quote(runtime.serverUrl)}${config} ${currentCliCommand()} --as ${quote(runtime.agent.handle)} delivery`;
		coordinator = new DeliveryCoordinator(
			options.chat,
			inspection,
			{ ...owner.owner, nextPosition: owner.nextPosition },
			(input) => {
				assertCurrent();
				return runtime.api.appendOperation(options.chat, input);
			},
			async (proof, signal) => {
				try {
					return await runtime.api.checkWriter(options.chat, proof, signal);
				} catch (error) {
					if (error instanceof CliError && error.code === "writer_fenced") {
						process.stderr.write("Writer ownership changed; stopping native delivery.\n");
						stop();
					}
					throw error;
				}
			},
			adapter,
			prefix,
			Date.now,
			assertCurrent,
		);
		server = Bun.serve({ unix: socket, maxRequestBodySize: 1048576, fetch: ipcHandler(coordinator, token, runtime) });
		await chmod(socket, 0o600);
		process.stderr.write(
			`${prefix}\nWriter ${owner.owner.ownerId} active. Recovery: stop, inspect, and restart with --review-owner and --review-tail.\n`,
		);
		if (adapter instanceof ClaudeAdapter) {
			const { StdioServerTransport } = await import("@modelcontextprotocol/sdk/server/stdio.js");
			await adapter.attach(new StdioServerTransport());
		}
		await Promise.all([receive(runtime, coordinator, lifetime.signal), present(coordinator, lifetime.signal)]);
	} finally {
		lifetime.abort();
		server?.stop(true);
		await adapter.close();
		await rm(directory, { recursive: true, force: true });
		process.removeListener("SIGINT", stop);
		process.removeListener("SIGTERM", stop);
	}
}
