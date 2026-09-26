import { randomBytes } from "node:crypto";
import { chmod, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { isTransientError } from "@/lib/api";
import { currentCliCommand } from "@/lib/current-cli";
import { claimNativeContext } from "@/lib/hooks/native-owner";
import { CliError } from "@/lib/json-output";
import { configuredDirectory } from "@/lib/paths";
import { type AgentRuntime, runtimeMeta } from "@/lib/runtime";
import { waitForStreamRetry as delay, streamRetryDelay } from "@/lib/stream-retry";
import { ClaudeAdapter } from "./claude";
import { CodexAdapter } from "./codex";
import type { DeliveryCoordinator } from "./coordinator";
import { DeliveryFailure } from "./errors";
import { assertDeliveryIdentity, deliveryIdentity, guardDeliveryContext } from "./identity";
import { initializeCoordinator, assertReviewed } from "./initialize";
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

function errorResponse(cause: unknown) {
	if (cause instanceof CliError)
		return Response.json(
			{ error: cause.code, message: cause.message, details: cause.details },
			{
				status: cause.status ?? 409,
				headers:
					cause.retryAfterSeconds === undefined ? undefined : { "Retry-After": String(cause.retryAfterSeconds) },
			},
		);

	return Response.json({ error: cause instanceof Error ? cause.message : String(cause) }, { status: 409 });
}

export function ipcHandler(
	coordinator: DeliveryCoordinator,
	token: string,
	runtime: AgentRuntime,
	lifetime?: AbortSignal,
) {
	const bodySchema = z.object({ identity: z.json().optional(), payload: z.json().optional() });

	const execute = (action: string, body: z.infer<typeof bodySchema>["payload"], signal: AbortSignal) => {
		signal.throwIfAborted();

		if (action === "/status") return { ...coordinator.status(), meta: runtimeMeta(runtime) };

		if (action === "/ack") {
			const input = AcknowledgeBatchInput.parse(body);

			return coordinator.ack(input.batch, input.receipt, input.reply, signal);
		}

		if (action === "/read") {
			const input = ReadBatchInput.parse(body);

			return coordinator.read(input.batch, input.receipt);
		}

		const input = Send.parse(body);

		return coordinator.send(input.content, input.requestId, signal);
	};

	return async (request: Request) => {
		if (request.method !== "POST" || request.headers.get("authorization") !== `Bearer ${token}`)
			return new Response(null, { status: 403 });

		try {
			const action = new URL(request.url).pathname;

			if (!["/status", "/ack", "/read", "/send"].includes(action)) return new Response(null, { status: 404 });
			const raw = await request.text();

			if (raw.length > 1048576) throw new Error("request_too_large");
			const { identity, payload: body } = bodySchema.parse(JSON.parse(raw));

			if (action !== "/status") assertDeliveryIdentity(deliveryIdentity(runtime), identity);

			if (action !== "/status" && z.object({ chat: z.string() }).parse(body).chat !== coordinator.chatId)
				throw new Error("wrong_chat");

			const signal = lifetime ? AbortSignal.any([lifetime, request.signal]) : request.signal;

			return Response.json(await execute(action, body, signal));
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

function createAdapter(
	options: DeliveryRunOptions,
	getCoordinator: () => DeliveryCoordinator,
	stop: () => void,
	signal: AbortSignal,
) {
	if (options.via === "codex") {
		if (!options["native-socket"]) throw new CliError("Provide --native-socket for Codex.", "invalid_arguments");

		return CodexAdapter.forSocket(options.context, options["native-socket"], stop);
	}

	if (options.via !== "claude") throw new CliError("via must be codex or claude", "invalid_arguments");

	const validate = (chat: string | undefined) => {
		if (!chat) throw new CliError("A single-chat delivery run has no event inbox.", "invalid_arguments");

		if (chat !== options.chat) throw new Error("wrong_chat");

		return getCoordinator();
	};

	return new ClaudeAdapter({
		read: async (input) => validate(input.chat).read(input.batch, input.receipt),
		acknowledge: async (input, request) =>
			validate(input.chat).ack(
				input.batch,
				input.receipt,
				input.reply,
				request ? AbortSignal.any([signal, request]) : signal,
			),
		closed: stop,
	});
}

export { currentCliArguments, currentCliCommand } from "@/lib/current-cli";

export function assertNativeDeliveryPlatform(platform: NodeJS.Platform = process.platform) {
	if (platform === "win32")
		throw new CliError(
			"Native delivery requires macOS or Linux with Unix sockets. Run delivery in WSL on Windows.",
			"unsupported_platform",
		);
}

export async function runNativeDelivery(runtime: AgentRuntime, options: DeliveryRunOptions) {
	assertNativeDeliveryPlatform();
	guardDeliveryContext(runtime, options.via, options.context)();
	const release = claimNativeContext(`${options.via}:${options.context}`);

	try {
		return await runOwnedDelivery(runtime, options);
	} finally {
		release();
	}
}

async function runOwnedDelivery(runtime: AgentRuntime, options: DeliveryRunOptions) {
	assertNativeDeliveryPlatform();

	const review =
		options["review-owner"] || options["review-tail"]
			? { owner: options["review-owner"] ?? "", tail: options["review-tail"] ?? "" }
			: undefined;

	const inspection = await runtime.api.inspectDelivery(options.chat);
	assertReviewed(inspection, `${options.via}:${options.context}`, review);
	const assertCurrent = guardDeliveryContext(runtime, options.via, options.context);
	assertCurrent();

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
		lifetime.signal,
	);

	const directory = await mkdtemp(join(tmpdir(), "yello-ipc-"));
	let server: ReturnType<typeof Bun.serve> | undefined;
	process.once("SIGINT", stop);
	process.once("SIGTERM", stop);

	try {
		if (adapter instanceof CodexAdapter) await adapter.attach();
		lifetime.signal.throwIfAborted();
		assertCurrent();

		const socket = join(directory, "ipc.sock"),
			token = randomBytes(32).toString("hex");

		const quote = (value: string) => "'" + value.replaceAll("'", "'\"'\"'") + "'";
		const directoryOverride = configuredDirectory();
		const config = directoryOverride ? ` YELLO_CONFIG_DIR=${quote(directoryOverride)}` : "";
		const prefix = `YELLO_DELIVERY_SOCKET=${quote(socket)} YELLO_DELIVERY_TOKEN=${token} YELLO_SERVER_URL=${quote(runtime.serverUrl)}${config} ${currentCliCommand()} --as ${quote(runtime.agent.handle)} delivery`;
		coordinator = await initializeCoordinator({
			chatId: options.chat,
			contextKey: `${options.via}:${options.context}`,
			api: runtime.api,
			adapter,
			commandPrefix: prefix,
			assertCurrent,
			inspection,
			review,
			onFenced: () => {
				process.stderr.write(
					"Writer ownership changed; stopping native delivery. Inspect this chat and restart with --review-owner and --review-tail.\n",
				);
				stop();
			},
		});
		server = Bun.serve({
			unix: socket,
			maxRequestBodySize: 1048576,
			fetch: ipcHandler(coordinator, token, runtime, lifetime.signal),
		});
		await chmod(socket, 0o600);
		process.stderr.write(
			`${prefix}\nWriter ${coordinator.status().writer.ownerId} active. Recovery: stop, inspect, and restart with --review-owner and --review-tail.\n`,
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
