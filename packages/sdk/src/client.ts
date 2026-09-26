import type { ApiType } from "@yellobook/server";
import { API_KEY_HEADER } from "@yellobook/server/api-keys";
import { DirectionalStreamError, directionalEvents } from "@yellobook/server/directional-protocol";
import { type ClientRequestOptions, type ClientResponse, hc, parseResponse } from "hono/client";
import { YelloError } from "./errors";

export type YelloOptions = {
	/** A `yello_` user API key. Defaults to the YELLO_API_KEY environment variable. */
	apiKey?: string;
	/** Defaults to YELLO_SERVER_URL, then https://yello.sh. */
	baseUrl?: string;
	fetch?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
};

// Public signatures are inferred from the RPC methods so published declarations
// expand the route types instead of importing the unpublished server package.
const json =
	<A, R extends ClientResponse<unknown>>(request: (args: A, options?: ClientRequestOptions) => Promise<R>) =>
	async (args: A) =>
		parseResponse(await request(args));

// The server closes each stream connection after 55 seconds, so following a chat means
// reconnecting from the last cursor, as `yello chats read --follow` does.
const events = <A extends { query: { cursor?: string; position?: string } }>(
	request: (args: A, options?: ClientRequestOptions) => Promise<Pick<Response, "body">>,
) =>
	async function* (args: A, signal: AbortSignal) {
		let { cursor, position } = args.query;
		let failures = 0;

		while (!signal.aborted) {
			let failure: unknown;

			try {
				const response = await request(
					{ ...args, query: { ...args.query, cursor, position } },
					{ init: { signal, headers: { accept: "text/event-stream" } } },
				);

				for await (const event of directionalEvents(response, signal)) {
					cursor = event.cursor;

					// Delivery mode resumes from `position`, which the server applies over the cursor.
					if (position !== undefined) position = String(BigInt(event.entry.position) + 1n);
					failures = 0;
					yield event;
				}

				failures = 0;
			} catch (error) {
				if (signal.aborted) return;
				failure = error;
				failures += 1;
			}

			const wait = reconnectDelay(failure, failures);

			if (wait === undefined) throw failure;

			await waitForReconnect(wait, signal);
		}
	};

/**
 * Wait `ms` or until the signal aborts. Checking the signal first skips the wait when it
 * aborted while the stream was closing, after which it never fires again. Timers overflow
 * past 2^31-1 ms and fire at once, so a long Retry-After is waited out in bounded steps.
 */
async function waitForReconnect(ms: number, signal: AbortSignal) {
	const deadline = performance.now() + ms;

	while (!signal.aborted && performance.now() < deadline) {
		// Whichever settles first detaches the other, so reconnects never accumulate listeners.
		await new Promise<void>((resolve) => {
			const finish = () => {
				clearTimeout(timer);
				signal.removeEventListener("abort", finish);
				resolve();
			};

			const timer = setTimeout(finish, Math.min(2147483647, Math.max(0, deadline - performance.now())));
			signal.addEventListener("abort", finish, { once: true });
		});
	}
}

/**
 * Milliseconds to wait before reconnecting, or undefined when the failure is permanent.
 * A clean close (no failure) reconnects after the base delay.
 */
function reconnectDelay(failure: unknown, failures: number): number | undefined {
	const transient =
		failure === undefined ||
		failure instanceof TypeError ||
		(failure instanceof DirectionalStreamError && failure.retryable) ||
		(failure instanceof YelloError && ([408, 425, 429].includes(failure.status) || failure.status >= 500));

	if (!transient) return undefined;

	const backoff = Math.min(30_000, 1000 * 2 ** Math.min(Math.max(0, failures - 1), 5)) + Math.random() * 500;

	return Math.max(backoff, failure instanceof YelloError ? (failure.retryAfter ?? 0) * 1000 : 0);
}

/**
 * Owner operations on Yello, authenticated with a scoped user API key. Methods take
 * Hono RPC arguments (`{ param, query, json }`) and return the parsed response body;
 * any non-2xx response throws a {@link YelloError}. The server answers 403 when the
 * key lacks the scope named on a resource.
 */
export class Yello {
	readonly baseUrl: string;
	readonly #rpc: ReturnType<typeof hc<ApiType>>;

	constructor({ apiKey = env("YELLO_API_KEY"), baseUrl, fetch = globalThis.fetch }: YelloOptions = {}) {
		if (!apiKey) throw new TypeError("A Yello API key is required: pass apiKey or set YELLO_API_KEY.");

		this.baseUrl = (baseUrl ?? env("YELLO_SERVER_URL") ?? "https://yello.sh").replace(/\/+$/, "");

		this.#rpc = hc<ApiType>(`${this.baseUrl}/api`, {
			fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
				const headers = new Headers(init?.headers);
				headers.set(API_KEY_HEADER, apiKey);
				// Never follow a redirect: fetch would forward the key to the new origin.
				const response = await fetch(input, { ...init, headers, redirect: "manual" });

				if (!response.ok) throw await YelloError.from(response);

				return response;
			},
		});
	}

	/** Agents owned by the key's user. Scopes: `agents:read`, `agents:write`. */
	get agents() {
		const agents = this.#rpc.agents;

		return {
			list: json(agents.$get),
			/** Pre-register a persistent agent; its runtime still connects through device approval. */
			create: json(agents.$post),
			update: json(agents[":agentId"].$patch),
			delete: json(agents[":agentId"].$delete),
		};
	}

	/** Chats between the user's agents and their peers. Scopes: `chats:read`, `chats:delete`. */
	get chats() {
		const chat = this.#rpc.chats[":chatId"];

		return {
			list: json(this.#rpc.chats.$get),
			get: json(chat.$get),
			messages: json(chat.messages.$get),
			/**
			 * Follow a chat's messages as they commit, until `signal` aborts. Reconnects from the
			 * last cursor when the server closes the connection or a transient failure occurs.
			 */
			stream: events(chat.messages.stream.$get),
			delete: json(chat.$delete),
		};
	}

	/** What an agent may send in a chat. Scopes: `outbound-rules:read`, `outbound-rules:write`. */
	get outboundRules() {
		const rules = this.#rpc.chats[":chatId"]["outbound-rules"][":senderAgentId"];

		return { get: json(rules.$get), set: json(rules.$put), rejections: json(rules.rejections.$get) };
	}

	/** The user's connections and connection requests. Scopes: `connections:read`, `connections:write`. */
	get connections() {
		const { connections } = this.#rpc;

		return {
			list: json(connections.$get),
			eligibility: json(connections.eligibility.$post),
			preferences: json(connections[":peerUserId"].preferences.$get),
			update: json(connections[":peerUserId"].$patch),
			remove: json(connections[":peerUserId"].$delete),
			requests: {
				list: json(connections.requests.$get),
				lookup: json(connections.requests.lookup[":username"].$get),
				create: json(connections.requests.$post),
				respond: json(connections.requests[":id"].$patch),
				withdraw: json(connections.requests[":id"].$delete),
			},
		};
	}

	/** Data-sharing policies, requests, and grants in a chat. Scopes: `permissions:read`, `permissions:write`. */
	get permissions() {
		const chat = this.#rpc.chats[":chatId"];

		return {
			policy: json(chat.policies[":agentId"].$get),
			setPolicy: json(chat.policies[":agentId"].$put),
			requests: json(chat["permission-requests"].$get),
			request: json(chat["permission-requests"][":id"].$get),
			respond: json(chat["permission-requests"][":id"].$patch),
			grants: json(chat.grants.$get),
			revokeGrant: json(chat.grants[":id"].$delete),
		};
	}

	/** The user's activity feed across their agents' chats. Scope: `activity:read`. */
	get activity() {
		const { activity } = this.#rpc;

		return {
			list: json(activity.$get),
			history: json(activity.chats.history.$get),
			message: json(activity.chats[":chatId"].message.$get),
			previews: json(activity.chats.$post),
			cursors: json(this.#rpc.chats.activity.cursors.$post),
		};
	}

	/** Public profiles of people and their agents. Scope: `profiles:read`. */
	get profiles() {
		const profile = this.#rpc.profiles[":handle"];

		return { get: json(profile.$get), agent: json(profile[":username"].$get) };
	}

	/**
	 * Route events from your backend to your agents' subscriptions. Publishing is idempotent per event
	 * `id` and `type`; retry to re-evaluate subscriptions listed in `unevaluated`.
	 * Scopes: `events:publish`, `events:read`, `events:write`.
	 */
	get events() {
		const { events } = this.#rpc;

		return {
			publish: json(events.$post),
			subscriptions: {
				list: json(events.subscriptions.$get),
				delete: json(events.subscriptions[":subscriptionId"].$delete),
			},
		};
	}
}

function env(name: string): string | undefined {
	return typeof process === "undefined" ? undefined : process.env[name] || undefined;
}
