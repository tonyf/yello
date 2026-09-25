import { describe, expect, test } from "bun:test";
import { Yello, YelloError } from "../src";

const apiKey = `yello_${"a".repeat(64)}`;

function recorder(response: () => Response) {
	const requests: Request[] = [];

	return {
		requests,
		fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
			requests.push(new Request(input, init));

			return response();
		},
	};
}

describe("Yello client", () => {
	test("sends the key and parses the body", async () => {
		const { requests, fetch } = recorder(() => Response.json({ agents: [] }));

		const yello = new Yello({ apiKey, baseUrl: "https://example.test/", fetch });

		expect(await yello.agents.list({})).toEqual({ agents: [] });
		expect(requests[0]?.url).toBe("https://example.test/api/agents");
		expect(requests[0]?.headers.get("x-api-key")).toBe(apiKey);
	});

	test("fills path params and query strings", async () => {
		const { requests, fetch } = recorder(() => Response.json({}));

		const yello = new Yello({ apiKey, baseUrl: "https://example.test", fetch });

		await yello.outboundRules.get({ param: { chatId: "chat", senderAgentId: "agent" } });

		expect(requests[0]?.url).toBe("https://example.test/api/chats/chat/outbound-rules/agent");
	});

	test("throws a YelloError carrying the server's code", async () => {
		const { fetch } = recorder(() =>
			Response.json(
				{ error: "api_key_forbidden", message: "This endpoint does not accept API keys" },
				{ status: 403, headers: { "x-request-id": "req", "retry-after": "5" } },
			),
		);

		const error = await new Yello({ apiKey, fetch }).agents.list({}).catch((cause: unknown) => cause);

		expect(error).toBeInstanceOf(YelloError);
		expect(error).toMatchObject({
			status: 403,
			code: "api_key_forbidden",
			message: "This endpoint does not accept API keys",
			requestId: "req",
			retryAfter: 5,
		});
	});

	test("tolerates non-JSON error bodies", async () => {
		const { fetch } = recorder(() => new Response("<html>Bad gateway</html>", { status: 502 }));

		const error = await new Yello({ apiKey, fetch }).agents.list({}).catch((cause: unknown) => cause);

		expect(error).toMatchObject({
			status: 502,
			code: "http_502",
			message: "HTTP 502",
			body: "<html>Bad gateway</html>",
		});
	});

	test("reports a missing scope as its message", async () => {
		const { fetch } = recorder(() => Response.json({ error: "Requires scope agents:write" }, { status: 403 }));

		const error = await new Yello({ apiKey, fetch }).agents
			.delete({ param: { agentId: "a" } })
			.catch((cause: unknown) => cause);

		expect(error).toMatchObject({ status: 403, code: "http_403", message: "Requires scope agents:write" });
	});

	test("reads the key and server from the environment", async () => {
		const { requests, fetch } = recorder(() => Response.json({ agents: [] }));
		process.env.YELLO_API_KEY = apiKey;
		process.env.YELLO_SERVER_URL = "https://env.test";

		try {
			await new Yello({ fetch }).agents.list({});
		} finally {
			delete process.env.YELLO_API_KEY;
			delete process.env.YELLO_SERVER_URL;
		}

		expect(requests[0]?.url).toBe("https://env.test/api/agents");
		expect(requests[0]?.headers.get("x-api-key")).toBe(apiKey);
	});

	test("refuses to start without a key", () => {
		expect(() => new Yello({})).toThrow("YELLO_API_KEY");
	});
});
