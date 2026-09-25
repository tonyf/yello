import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateKeypair } from "@auth/agent";
import { z } from "zod";
import { FileAgentStorage } from "./agent-storage";
import { telemetryCommand, telemetryEnabled } from "./telemetry";

const cleanup: Array<() => void | Promise<void>> = [];

afterEach(async () => {
	while (cleanup.length) await cleanup.pop()?.();
});

test("local-only commands stay excluded behind global flags", () => {
	expect(telemetryEnabled(["--as", "owner/agent", "privacy", "check", "secret"])).toBe(false);
	expect(telemetryEnabled(["--session=private", "notifications", "show", "secret"])).toBe(false);
	expect(telemetryEnabled(["--as"])).toBe(false);
	expect(telemetryEnabled(["profile", "@person"])).toBe(true);
});

test("command labels stop before arguments, flags and unknown subcommands", () => {
	const root = { subCommands: { chats: { subCommands: { send: {} } } } };
	expect(telemetryCommand(["chats", "send", "private-chat", "secret"], root)).toBe("yello chats send");
	expect(telemetryCommand(["chats", "--secret", "send"], root)).toBe("yello chats");
	expect(telemetryCommand(["secret"], root)).toBe("yello");
});

test("fetch propagation is origin-limited, preserves Request data, and stops on redirects or disabled telemetry", async () => {
	const proc = Bun.spawn([process.execPath, "e2e/fixtures/tracing-fetch.ts"], {
		cwd: join(import.meta.dir, "../.."),
		stdout: "pipe",
		stderr: "pipe",
	});

	const [output, stderr, exitCode] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	]);

	expect(exitCode, stderr).toBe(0);

	const requests = z
		.array(
			z.object({
				url: z.string(),
				method: z.string(),
				body: z.string(),
				trace: z.string().nullable(),
				baggage: z.string().nullable(),
				authorization: z.string().nullable(),
				redirect: z.string(),
			}),
		)
		.parse(JSON.parse(output));

	expect(requests[0]).toMatchObject({
		method: "POST",
		body: "fixture-body",
		authorization: "fixture-token",
		redirect: "manual",
	});
	expect(requests[0]?.trace).toMatch(/^[a-f0-9]{32}-[a-f0-9]{16}-1$/);
	expect(requests[0]?.baggage).toContain("sentry-trace_id=");

	for (const request of requests.slice(1)) expect(request.trace).toBeNull();
});

test("completed requests export without retaining children on a running command", async () => {
	const proc = Bun.spawn([process.execPath, "e2e/fixtures/tracing-lifetime.ts"], {
		cwd: join(import.meta.dir, "../.."),
		stdout: "pipe",
		stderr: "pipe",
	});

	const [output, stderr, exitCode] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	]);

	expect(exitCode, stderr).toBe(0);
	expect(JSON.parse(output)).toEqual({ exported: 1500, descendants: 1, sameTrace: true, sameParent: true });
});

test("CLI instrumentation does not trace local connector HTTP traffic", async () => {
	const envelopes: string[] = [];

	const collector = Bun.serve({
		port: 0,
		async fetch(request) {
			envelopes.push(await request.text());

			return Response.json({});
		},
	});

	cleanup.push(() => collector.stop(true));

	const proc = Bun.spawn([process.execPath, "e2e/fixtures/tracing-boundaries.ts"], {
		cwd: join(import.meta.dir, "../.."),
		env: { ...process.env, YELLO_SENTRY_DSN: `http://public@127.0.0.1:${collector.port}/1` },
		stdout: "pipe",
		stderr: "pipe",
	});

	const [exitCode, stderr] = await Promise.all([
		proc.exited,
		new Response(proc.stderr).text(),
		new Response(proc.stdout).text(),
	]);

	expect(exitCode, stderr).toBe(0);
	expect(envelopes.join("\n")).toContain("boundary command");
	expect(envelopes.join("\n")).not.toContain("private-connector-path");
	expect(envelopes.join("\n")).not.toContain("local-only");
});

const Event = z.object({
	type: z.string().optional(),
	transaction: z.string().optional(),
	contexts: z
		.object({
			trace: z.object({
				trace_id: z.string(),
				span_id: z.string(),
				parent_span_id: z.string().optional(),
				data: z.record(z.string(), z.json()).optional(),
			}),
		})
		.optional(),
	tags: z.record(z.string(), z.string()).optional(),
	items: z
		.array(
			z.object({
				trace_id: z.string(),
				body: z.string(),
				attributes: z.record(z.string(), z.object({ value: z.json() })),
			}),
		)
		.optional(),
});

async function cliProcess(args: string[], env: NodeJS.ProcessEnv) {
	const executable = process.env.YELLO_TEST_EXECUTABLE;
	const command = executable ? [executable, ...args] : [process.execPath, "src/index.ts", ...args];

	const proc = Bun.spawn(command, {
		cwd: join(import.meta.dir, "../.."),
		env: {
			...process.env,
			AI_AGENT: "test",
			CODEX_THREAD_ID: "",
			CLAUDE_CODE_SESSION_ID: "",
			YELLO_AGENT_SESSION: "telemetry",
			...env,
		},
		stdout: "pipe",
		stderr: "pipe",
	});

	const [exitCode, stderr] = await Promise.all([
		proc.exited,
		new Response(proc.stderr).text(),
		new Response(proc.stdout).text(),
	]);

	return { exitCode, stderr };
}

test("CLI command, server error, Sentry logs and stdout share a trace and request ID", async () => {
	const payloads: Array<{ project: string; event: z.infer<typeof Event> }> = [];

	const collector = Bun.serve({
		port: 0,
		async fetch(request) {
			const lines = (await request.text()).trim().split("\n");

			for (let i = 1; i + 1 < lines.length; i += 2) {
				const parsed = Event.safeParse(JSON.parse(lines[i + 1] ?? "{}"));

				if (parsed.success) payloads.push({ project: new URL(request.url).pathname, event: parsed.data });
			}

			return Response.json({});
		},
	});

	cleanup.push(() => collector.stop(true));
	const dsn = `http://public@127.0.0.1:${collector.port}`;

	const server = Bun.spawn([process.execPath, "integration/fixtures/telemetry.ts"], {
		cwd: join(import.meta.dir, "../../../server"),
		env: { ...process.env, NODE_ENV: "production", SENTRY_DSN: `${dsn}/2` },
		stdout: "pipe",
		stderr: "pipe",
	});

	cleanup.push(async () => {
		server.kill();
		await server.exited;
	});
	const reader = server.stdout.getReader();
	const first = await reader.read();
	const url = new TextDecoder().decode(first.value).trim();
	expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
	const directory = mkdtempSync(join(tmpdir(), "yello-telemetry-"));
	cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
	const storage = new FileAgentStorage(join(directory, "state.json"));
	await storage.setAgentConnection("telemetry-runtime", {
		agentId: "telemetry-runtime",
		hostId: "fixture",
		providerName: "Yello",
		issuer: `${url}/api/auth`,
		mode: "delegated",
		agentKeypair: await generateKeypair(),
		capabilityGrants: [{ capability: "profile:read", status: "active" }],
		createdAt: Date.now(),
	});
	storage.setIdentity("fixture/agent", "telemetry-runtime", url, { kind: "persistent" });

	const result = await cliProcess(["--as", "fixture/agent", "profile", "@private-argument"], {
		YELLO_CONFIG_DIR: directory,
		YELLO_SERVER_URL: url,
		YELLO_SENTRY_DSN: `${dsn}/1`,
	});

	expect(result.exitCode, result.stderr).toBe(1);
	await fetch(`${url}/flush`);

	const cli = payloads.find(
		({ project, event }) =>
			project.includes("/1/") && event.type === "transaction" && event.transaction === "yello profile",
	)?.event;

	const serverError = payloads.find(
		({ project, event }) =>
			project.includes("/2/") &&
			event.tags?.runtime_agent_id === "telemetry-runtime" &&
			event.type !== "transaction" &&
			!event.items,
	)?.event;

	expect(cli?.transaction).toBe("yello profile");
	expect(serverError?.contexts?.trace.trace_id).toBe(cli?.contexts?.trace.trace_id);
	expect(serverError?.tags?.request_id).toBeString();
	const requestId = serverError?.tags?.request_id;

	const request = payloads.find(
		({ project, event }) => project.includes("/1/") && event.transaction === "GET Yello API",
	)?.event;

	expect(request?.contexts?.trace.data?.request_id).toBe(requestId);
	expect(request?.contexts?.trace.parent_span_id).toBe(cli?.contexts?.trace.span_id);
	expect(request?.contexts?.trace.trace_id).toBe(cli?.contexts?.trace.trace_id);
	expect(serverError?.contexts?.trace.parent_span_id).toBe(request?.contexts?.trace.span_id);
	const logs = payloads.flatMap(({ event }) => event.items ?? []);
	const serverLog = logs.find((log) => log.body === "correlation fixture failure");
	const cliLog = logs.find((log) => log.body === "CLI command failed");
	expect(serverLog?.trace_id).toBe(cli?.contexts?.trace.trace_id);
	expect(cliLog?.trace_id).toBe(cli?.contexts?.trace.trace_id);
	expect(serverLog?.attributes.request_id?.value).toBe(requestId);
	expect(cliLog?.attributes.request_id?.value).toBe(requestId);
	expect(serverLog?.attributes.runtime_agent_id?.value).toBe("telemetry-runtime");
	// A missing default grant fails locally, but still carries command and runtime context.
	const connection = await storage.getAgentConnection("telemetry-runtime");

	if (!connection) throw new Error("Fixture connection missing");
	await storage.setAgentConnection("telemetry-runtime", { ...connection, capabilityGrants: [] });
	const beforeLocalFailure = payloads.length;

	const local = await cliProcess(["--as", "fixture/agent", "profile", "@private-argument"], {
		YELLO_CONFIG_DIR: directory,
		YELLO_SERVER_URL: url,
		YELLO_SENTRY_DSN: `${dsn}/1`,
	});

	expect(local.exitCode).toBe(1);

	const localEvents = payloads
		.slice(beforeLocalFailure)
		.filter(({ project }) => project.includes("/1/"))
		.map(({ event }) => event);

	const localError = localEvents.find(
		(event) => event.tags?.command === "yello profile" && !event.type && !event.items,
	);

	expect(localError?.tags?.runtime_agent_id).toBe("telemetry-runtime");
	expect(localError?.contexts?.trace.trace_id).toBe(
		localEvents.find((event) => event.type === "transaction")?.contexts?.trace.trace_id,
	);
	expect(
		localEvents
			.flatMap((event) => event.items ?? [])
			.some((log) => log.attributes.error_code?.value === "capability_not_granted"),
	).toBe(true);

	const concurrent = ["1".repeat(32), "2".repeat(32)];
	await Promise.all(
		concurrent.map((trace, index) =>
			fetch(`${url}/isolation/${index}`, { headers: { "sentry-trace": `${trace}-${"a".repeat(16)}-1` } }),
		),
	);
	await fetch(`${url}/flush`);
	const isolated = payloads.flatMap(({ event }) => event.items ?? []).filter((log) => log.body === "isolated request");

	for (const [index, trace] of concurrent.entries()) {
		expect(isolated.find((log) => log.trace_id === trace)?.attributes.runtime_agent_id?.value).toBe(
			`isolation-${index}`,
		);
	}

	server.kill();
	await server.exited;
	const output = await new Response(server.stderr).text();
	expect(output).toContain(`"trace_id":"${cli?.contexts?.trace.trace_id}"`);
	expect(output).toContain(`"request_id":"${requestId}"`);
	expect(JSON.stringify(payloads)).not.toContain("@private-argument");
});
