import * as Sentry from "@sentry/bun";
import { extractIdentityArg, extractSessionArg } from "./args";

/** Reuse CLI parsing so global identity/session flags cannot bypass local-only exclusions. */
export function telemetryEnabled(argv: string[]): boolean {
	try {
		const { argv: command } = extractSessionArg(extractIdentityArg(argv).argv);

		return !["privacy", "notifications"].includes(command[0] ?? "");
	} catch {
		// Invalid arguments have no command execution to diagnose.
		return false;
	}
}

type Command = { name?: string; subCommands?: Map<string, Command> | Record<string, Command> };

/** Only registered command names may enter telemetry; never positional values or flags. */
export function telemetryCommand(argv: string[], root: Command): string {
	const names = ["yello"];
	let command = root;

	for (const token of argv) {
		const next = command.subCommands instanceof Map ? command.subCommands.get(token) : command.subCommands?.[token];

		if (!next) break;
		names.push(token);
		command = next;
	}

	return names.join(" ");
}

export function setRuntimeAgent(agentId: string): void {
	Sentry.setTag("runtime_agent_id", agentId);
	Sentry.setAttributes({ runtime_agent_id: agentId });
	Sentry.getActiveSpan()?.setAttribute("runtime_agent_id", agentId);
}

/** Bun's native fetch does not use the Node SDK's Undici instrumentation. */
export function withYelloTracing(fetchFn: typeof globalThis.fetch, serverUrl: string): typeof globalThis.fetch {
	const origin = new URL(serverUrl).origin;

	const tracedFetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
		const url = new URL(input instanceof Request ? input.url : input.toString());

		if (url.origin !== origin || !Sentry.getClient()?.getDsn() || Sentry.getClient()?.getOptions().enabled === false)
			return fetchFn(input, init);
		const method = init?.method ?? (input instanceof Request ? input.method : "GET");

		return Sentry.startSpan(
			{
				name: `${method} Yello API`,
				op: "http.client",
				// Export requests while connectors stay alive, without retaining children on their command span.
				forceTransaction: true,
				attributes: { "http.request.method": method, "server.address": url.hostname },
			},
			async (span) => {
				const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));

				for (const [name, value] of Object.entries(Sentry.getTraceData())) headers.set(name, value);
				// Match the API boundary: do not forward trace or auth headers through redirects.
				const response = await fetchFn(input, { ...init, headers, redirect: "manual" });
				Sentry.setHttpStatus(span, response.status);
				const requestId = response.headers.get("x-request-id");

				if (requestId) span.setAttribute("request_id", requestId);

				return response;
			},
		);
	};

	return Object.assign(tracedFetch, { preconnect: fetchFn.preconnect });
}
