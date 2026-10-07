import { get } from "node:http";
import { captureException, close, sentry, startSpan } from "@sentry/hono/bun";
import { betterAuth } from "better-auth";
import { createAuthEndpoint } from "better-auth/api";
import { DrizzleQueryError } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { serverAuthDiagnostics } from "./auth-diagnostics";
import { serializeError } from "./logger";
import { serverSentryPrivacy } from "./sentry";

const markers = {
	content: "SYNTHETIC_MESSAGE_CONTENT",
	authorization: "SYNTHETIC_BEARER_SECRET",
	proof: "SYNTHETIC_DPOP_SECRET",
	cookie: "SYNTHETIC_SESSION_SECRET",
	gateway: "SYNTHETIC_GATEWAY_SECRET",
	query: "SYNTHETIC_OAUTH_CODE",
	response: "SYNTHETIC_RESPONSE_CONTENT",
};

const envelopes: string[] = [];

const loggedErrors: string[] = [];

const originalError = console.error;

const originalWarn = console.warn;

console.error = (...args) => loggedErrors.push(args.map(String).join(" "));

console.warn = (...args) => loggedErrors.push(args.map(String).join(" "));

const exceptionTypes: string[] = [];

let stackFrames = 0;

const exceptionEvent = z.object({
	exception: z
		.object({
			values: z.array(
				z.object({
					type: z.string().optional(),
					stacktrace: z.object({ frames: z.array(z.object({})) }).optional(),
				}),
			),
		})
		.optional(),
});

const app = new Hono();

app.use(
	"*",
	sentry(app, {
		dsn: "https://synthetic@example.invalid/1",
		tracesSampleRate: 1,
		...(process.argv.includes("--unsafe") ? { dataCollection: {} } : serverSentryPrivacy),
		transport: () => ({
			send: async (envelope) => {
				envelopes.push(JSON.stringify(envelope));

				for (const [_header, payload] of envelope[1]) {
					const event = exceptionEvent.safeParse(payload);

					if (!event.success) continue;

					for (const exception of event.data.exception?.values ?? []) {
						exceptionTypes.push(exception.type ?? "Error");
						stackFrames += exception.stacktrace?.frames.length ?? 0;
					}
				}

				return { statusCode: 200 };
			},
			flush: async () => {
				await Bun.sleep(50);

				return true;
			},
		}),
	}),
);

const fixtureAuth = betterAuth({
	...serverAuthDiagnostics,
	baseURL: "http://localhost:3000",
	secret: "synthetic-fixture-secret-with-at-least-32-characters",
	plugins: [
		{
			id: "diagnostic-fixture",
			endpoints: {
				failure: createAuthEndpoint("/failure", { method: "GET" }, async () => {
					throw new DrizzleQueryError(
						"insert into fixture values ($1)",
						[markers.content],
						new Error(markers.authorization),
					);
				}),
			},
		},
	],
});

app.all("/api/auth/failure", (c) => fixtureAuth.handler(c.req.raw));

const upstream = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response(markers.response) });

const upstreamUrl = `http://127.0.0.1:${upstream.port}/gateway?code=${markers.query}`;

app.post("/mcp", async (c) => {
	await c.req.json();
	await (await fetch(upstreamUrl)).text();
	await new Promise<void>((resolve, reject) => {
		get(upstreamUrl, (response) => {
			response.resume();
			response.on("end", resolve);
		}).on("error", reject);
	});
	throw new DrizzleQueryError(
		"insert into chat_message values ($1)",
		[markers.content],
		Object.assign(new Error(markers.authorization), { code: "23505" }),
	);
});

app.post("/mcp/malformed", async (c) => c.json(await c.req.json()));

app.post("/api/auth/oauth2/token", async (c) => {
	await c.req.parseBody();
	throw new Error("Synthetic OAuth failure");
});

app.onError((error, c) => {
	loggedErrors.push(JSON.stringify(serializeError(error)));

	return c.json({ error: markers.response }, 500);
});

const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: app.fetch });

const statuses: number[] = [];

function report() {
	const captured = envelopes.join("\n");
	loggedErrors.push(JSON.stringify(serializeError(markers.content)));
	console.log(
		JSON.stringify({
			statuses,
			envelopes: envelopes.length,
			exceptionTypes,
			stackFrames,
			diagnosticSpan: captured.includes("Synthetic HTTP diagnostic span"),
			sqlState: loggedErrors.some((line) => line.includes("23505")),
			logLeaked: Object.entries(markers)
				.filter(([_name, marker]) => loggedErrors.join("\n").includes(marker))
				.map(([name]) => name),
			leaked: Object.entries(markers)
				.filter(([_name, marker]) => captured.includes(marker))
				.map(([name]) => name),
		}),
	);
}

if (process.argv.includes("--fatal")) {
	process.on("exit", report);
	setTimeout(() => {
		throw new Error(markers.content);
	}, 1);
	setTimeout(() => {
		throw new Error(markers.authorization);
	}, 10);
} else
	try {
		for (const path of ["/mcp", "/mcp/malformed", "/api/auth/oauth2/token"]) {
			const json = path !== "/api/auth/oauth2/token";

			const response = await fetch(`http://127.0.0.1:${server.port}${path}?code=${markers.query}`, {
				method: "POST",
				headers: {
					"Content-Type": json ? "application/json" : "application/x-www-form-urlencoded",
					Authorization: `Bearer ${markers.authorization}`,
					DPoP: markers.proof,
					Cookie: `session=${markers.cookie}`,
					"X-Yello-Local-Gateway-Key": markers.gateway,
				},
				body:
					path === "/mcp/malformed"
						? markers.content
						: json
							? JSON.stringify({ content: markers.content })
							: `client_secret=${markers.content}`,
			});

			statuses.push(response.status);
			await response.text();
		}

		const authResponse = await fetch(`http://127.0.0.1:${server.port}/api/auth/failure`);
		statuses.push(authResponse.status);
		await authResponse.text();
		captureException({ content: markers.content, credential: markers.authorization });
		void Promise.reject({ content: markers.content, credential: markers.authorization });
		await Bun.sleep(20);

		startSpan(
			{
				name: "Synthetic HTTP diagnostic span",
				op: "http.server",
				attributes: {
					"url.full": `https://yello.sh/mcp?code=${markers.query}`,
					"url.query": `code=${markers.query}`,
					"http.query": `code=${markers.query}`,
					"http.request.method": "POST",
				},
			},
			() => {},
		);
		await close(5000);
		report();
	} finally {
		console.error = originalError;
		console.warn = originalWarn;
		await server.stop(true);
		await upstream.stop(true);
	}
