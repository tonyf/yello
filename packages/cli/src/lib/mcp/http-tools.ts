import { AsyncLocalStorage } from "node:async_hooks";
import { readPiiReport } from "@yellobook/privacy";
import type { HostedMcpContext } from "@yellobook/server/hosted-mcp";
import { z } from "zod";
import type { YelloApi } from "@/lib/api";
import type { DeliveryCoordinator } from "@/lib/delivery/coordinator";
import { initializeCoordinator, type DeliveryApi, type WriterReview } from "@/lib/delivery/initialize";
import { parseAgentHandle } from "@/lib/identity";
import { CliError } from "@/lib/json-output";
import { privacyStatus } from "@/lib/privacy/assets";
import { detectLocalPii, type PiiDetector } from "@/lib/privacy/detect";
import { requestScope } from "@/lib/request";
import { toolDescriptions, toolInputs, type ToolName } from "./contract";
import { ToolEffects } from "./effects";
import { LocalMcpClient, localMcpContextKey } from "./http-client";
import { ManagedWriterPool } from "./managed-writers";
import { toolError } from "./operations";
import { jsonData, type ToolArguments } from "./result";

type Call = {
	context: HostedMcpContext;
	client: LocalMcpClient;
	api: YelloApi;
	signal: AbortSignal;
	effects: ToolEffects;
};

const backendToolResult = z.object({
	structuredContent: z.object({ ok: z.boolean(), data: z.json().optional(), error: z.json().optional() }),
});

/** Local inference and native fenced writes; no persistent Yello credentials or model-selected identity. */
export class LocalMcpTools {
	private readonly calls = new AsyncLocalStorage<Call>();
	private readonly writers = new Map<string, Promise<DeliveryCoordinator>>();
	private readonly managedWriters: ManagedWriterPool | undefined;
	constructor(
		private readonly detector: PiiDetector = detectLocalPii,
		private readonly privacy: { location: "local" | "yello-cloud"; status: () => Promise<{ ready: boolean }> } = {
			location: "local",
			status: privacyStatus,
		},
	) {
		if (privacy.location === "yello-cloud") this.managedWriters = new ManagedWriterPool();
	}
	private current() {
		const call = this.calls.getStore();

		if (!call) throw new Error("Local MCP request context required");
		call.signal.throwIfAborted();

		return call;
	}
	private effect(kind: string, input: ToolArguments) {
		const { context, client, effects } = this.current();

		return effects.track(
			kind,
			{ serverUrl: client.config.api, agent: { id: context.agentId } },
			{ context: { key: localMcpContextKey(context) } },
			input,
		);
	}
	async call(
		client: LocalMcpClient,
		ceiling: HostedMcpContext,
		name: ToolName,
		input: ToolArguments,
		signal: AbortSignal,
	) {
		const effects = new ToolEffects();

		try {
			toolInputs[name].parse(input);
			const context = await client.context(ceiling);

			const detector: PiiDetector = async (content, parent) => {
				const report = await this.detector(content, parent ?? signal);
				await readPiiReport(content, report);
				signal.throwIfAborted();
				await client.context(context);

				return report;
			};

			const call = { context, client, api: client.api(context, detector), signal, effects };

			return await requestScope.run(signal, () =>
				this.calls.run(call, async () => {
					let data;

					switch (name) {
						case "send_message":
							data = await this.send(input);
							break;
						case "preview_message": {
							const value = toolInputs.preview_message.parse(input);
							data = await call.api.checkOutboundRules(value.chat_id, context.agentId, value.content);
							break;
						}

						case "publish_swarm_post": {
							const value = toolInputs.publish_swarm_post.parse(input);
							data = await this.effect(name, input).remote((dispatch) =>
								call.api.publishSwarmPost(value.swarm_id, value.body, value.parent_id, dispatch),
							);
							break;
						}

						case "save_swarm_brief": {
							const value = toolInputs.save_swarm_brief.parse(input);
							data = await this.effect(name, input).remote((dispatch) =>
								call.api.saveSwarmBrief(value.swarm_id, value.body, value.revision, dispatch),
							);
							break;
						}

						case "recover_delivery": {
							const value = toolInputs.recover_delivery.parse(input);

							data = await this.withWriter(
								value.chat_id,
								{ owner: value.reviewed_owner, tail: value.reviewed_tail },
								async (writer) => ({ chat_id: value.chat_id, inspection: writer.inspection }),
							);
							break;
						}

						default: {
							const run = (dispatch?: () => void) =>
								client.rpc(context, "tools/call", { name, arguments: input }, dispatch);

							const result = toolDescriptions[name].readOnly
								? await run()
								: await this.effect(name, input).remote(run);

							const structured = backendToolResult.parse(result).structuredContent;

							// The backend already retains its original mutation receipt on domain failures.
							if (!structured.ok) return structured;
							data = structured.data;

							if (name === "get_context")
								data = {
									...z.record(z.string(), z.json()).parse(data),
									privacy: {
										local_inference: this.privacy.location === "local",
										detection_location: this.privacy.location,
										content_writes: (await this.privacy.status()).ready ? "ready" : "blocked",
										setup_command: this.privacy.location === "local" ? "yello privacy setup" : undefined,
									},
								};
						}
					}

					await client.context(context);

					return { ok: true, data: jsonData(data) };
				}),
			);
		} catch (error) {
			return { ok: false, error: toolError(effects.error(error)) };
		}
	}
	private async send(input: ToolArguments) {
		const value = toolInputs.send_message.parse(input);
		const call = this.current();
		const content = value.content.trim();
		await call.client.requireScopes(call.context, ["chats:send"]);
		// Finish local detection before even resolving or creating a peer chat.
		const pii = await call.api.detectPii(content, call.signal);
		const baseApi = call.api;
		call.api = call.client.api(call.context, async (text) => {
			if (text !== content) throw new Error("Local MCP content changed after detection");
			call.signal.throwIfAborted();

			return pii;
		});
		const requestId = value.request_id ?? crypto.randomUUID();
		let chatId = value.chat_id;

		if (!chatId) {
			const peer = parseAgentHandle(value.peer_handle ?? "");
			const profile = await baseApi.profile(peer.handle);

			if (!("agent" in profile)) throw new CliError("The peer agent is unavailable.", "agent_not_found");
			chatId = (
				await this.effect("create_chat", { peer_handle: peer.handle, request_id: requestId }).remote((dispatch) =>
					baseApi.createChat(call.context.agentId, profile.agent.agentId, dispatch),
				)
			).id;
		}

		const receipt = { chat_id: chatId, request_id: requestId };

		try {
			const result = await this.withWriter(chatId, undefined, async (writer) => {
				await call.client.requireScopes(call.context, ["chats:send"]);

				return writer.send(content, requestId, call.signal);
			});

			this.effect("send_message", receipt).committed({ ...receipt, result });

			return { ...receipt, result };
		} catch (error) {
			if (error instanceof CliError)
				throw new CliError(error.message, error.code, error.status, { ...receipt, cause: error.details });
			throw error;
		}
	}
	private async withWriter<T>(
		chatId: string,
		review: WriterReview | undefined,
		run: (writer: DeliveryCoordinator) => Promise<T>,
	) {
		const context = this.current().context;
		const contextKey = localMcpContextKey(context);
		const key = JSON.stringify([contextKey, chatId]);

		if (this.managedWriters)
			return this.managedWriters.use(
				key,
				context.agentId,
				!!review,
				() => this.createWriter(chatId, contextKey, review),
				run,
			);

		return run(await this.writer(chatId, review));
	}
	private writer(chatId: string, review?: WriterReview) {
		const contextKey = localMcpContextKey(this.current().context);
		const key = JSON.stringify([contextKey, chatId]);
		const previous = this.writers.get(key);

		if (previous && !review) return previous;

		if (!previous && this.writers.size >= 500)
			throw new CliError("Local MCP writer capacity reached. Inspect and restart the process.", "writer_capacity");

		const pending = (async () => {
			if (previous) await (await previous).settled();

			return this.createWriter(chatId, contextKey, review);
		})().catch((error) => {
			if (this.writers.get(key) === pending) this.writers.delete(key);
			throw error;
		});

		this.writers.set(key, pending);

		return pending;
	}
	private createWriter(chatId: string, contextKey: string, review?: WriterReview) {
		const currentApi = () => {
			const call = this.current();

			if (localMcpContextKey(call.context) !== contextKey)
				throw new CliError("Writer binding changed.", "hosted_binding_changed");

			return call.api;
		};

		// Cached coordinators resolve a request's fresh API/token only inside its async context.
		const claim = { chat_id: chatId, reviewed_owner: review?.owner, reviewed_tail: review?.tail };
		const effect = this.effect("claim_writer", z.record(z.string(), z.json()).parse(jsonData(claim)));

		const api: DeliveryApi = {
			inspectDelivery: (...args) => currentApi().inspectDelivery(...args),
			claimWriter: (chat, input) =>
				effect.remote(
					(dispatch) => currentApi().claimWriter(chat, input, dispatch),
					() => ({ chat_id: chatId }),
				),
			appendOperation: (chat, input) =>
				this.effect("send_message", { chat_id: chat, request_id: input.operationId }).remote((dispatch) =>
					currentApi().appendOperation(chat, input, dispatch),
				),
			checkWriter: (...args) => currentApi().checkWriter(...args),
			stream: (...args) => currentApi().stream(...args),
			detectPii: (...args) => currentApi().detectPii(...args),
		};

		return initializeCoordinator({
			chatId,
			contextKey,
			api,
			commandPrefix: "",
			receivingAllowed: () => false,
			assertCurrent: () => {
				currentApi();
			},
			review,
		});
	}
	async close() {
		await this.managedWriters?.close();
		await Promise.allSettled([...this.writers.values()].map(async (entry) => (await entry).settled()));
		this.writers.clear();
	}
}
