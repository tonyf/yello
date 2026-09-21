// Exercise the installed pi SDK under Node, with a local connector and deterministic model stream.
import assert from "node:assert/strict";
import {
	appendFileSync,
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import {
	createAgentSession,
	DefaultResourceLoader,
	ModelRuntime,
	SessionManager,
	SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { DELIVERY_INSTRUCTIONS } from "../../delivery/envelope.ts";

const root = mkdtempSync(join(tmpdir(), "yello-pi-runtime-"));

const agentDir = join(root, "agent");

const packageDir = join(root, "package");

cpSync(fileURLToPath(new URL("../../../../skill", import.meta.url)), packageDir, { recursive: true });

mkdirSync(agentDir);

const queue = join(root, "incoming.jsonl");

const log = join(root, "connector.jsonl");

const startup = join(root, "startup.json");

const initialContext =
	'Yello session context. alice/pi-fixture.\nPeer data: {"handle":"alice/payments","description":"Investigating payment failures"}';

const resumedContext =
	'Yello session context. alice/pi-fixture.\nPeer data: {"handle":"alice/payments","description":"Reviewing settlement results"}';

const tools = [
	{
		name: "set_context",
		description: "Update this task context",
		readOnly: false,
		inputSchema: Type.Object({ description: Type.Optional(Type.String()), name: Type.Optional(Type.String()) }),
	},
];

writeFileSync(startup, JSON.stringify({ state: "pending", content: initialContext, tools }));

writeFileSync(queue, "");

const wrapper = join(root, "yello-fixture");

writeFileSync(
	wrapper,
	`#!${process.execPath}
const fs = require("node:fs"), readline = require("node:readline");
const record = (data) => fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(data) + "\\n");
record({args: process.argv.slice(2), env: {PI_SESSION_ID:process.env.PI_SESSION_ID,CODEX_THREAD_ID:process.env.CODEX_THREAD_ID,CLAUDE_CODE_SESSION_ID:process.env.CLAUDE_CODE_SESSION_ID}, pid:process.pid});
if (process.argv[2] === "agent") { console.log(JSON.stringify({ok:true,data:{description:process.argv[5]}})); process.exit(0); }
const contextKey = "pi:" + process.argv[5];
let offset = fs.readFileSync(${JSON.stringify(queue)}, "utf8").length;
console.log(JSON.stringify({type:"context",contextKey,...JSON.parse(fs.readFileSync(${JSON.stringify(startup)}, "utf8"))}));
readline.createInterface({input:process.stdin}).on("line", line => { const input = JSON.parse(line); record(input); if (input.type === "tool_call" && input.input.description !== "hold-across-reload") console.log(JSON.stringify({type:"tool_result",contextKey,id:input.id,result:{ok:true,data:input.input}})); }).on("close", () => process.exit(0));
setInterval(() => { const text = fs.readFileSync(${JSON.stringify(queue)}, "utf8"); const added = text.slice(offset); offset = text.length; for (const line of added.trim().split("\\n")) if (line) console.log(JSON.stringify({type:"delivery",contextKey,content:line})); }, 20);
`,
	{ mode: 0o755 },
);

process.env.YELLO_BIN = wrapper;

process.env.CODEX_THREAD_ID = "inherited-codex";

process.env.CLAUDE_CODE_SESSION_ID = "inherited-claude";

process.env.YELLO_AGENT_SESSION = "inherited-alias";

const settingsManager = SettingsManager.create(root, agentDir);

const modelRuntime = await ModelRuntime.create({
	authPath: join(agentDir, "auth.json"),
	modelsPath: join(agentDir, "models.json"),
	refreshOnCreate: false,
});

const model = {
	id: "fixture",
	name: "Fixture",
	api: "openai-completions",
	provider: "yello-fixture",
	baseUrl: "http://127.0.0.1:1",
	reasoning: false,
	input: ["text"],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 100000,
	maxTokens: 1000,
};

modelRuntime.registerProvider(model.provider, {
	api: model.api,
	apiKey: "local-test-only",
	baseUrl: model.baseUrl,
	models: [model],
});

const resourceLoader = new DefaultResourceLoader({
	cwd: root,
	agentDir,
	settingsManager,
	noContextFiles: true,
	additionalExtensionPaths: [packageDir],
});

let session;

try {
	await resourceLoader.reload();
	assert.deepEqual(resourceLoader.getExtensions().errors, []);
	assert.equal(resourceLoader.getExtensions().extensions.length, 1);
	assert.ok(resourceLoader.getSkills().skills.some((skill) => skill.name === "yello-agent"));
	let releaseTool;
	let toolStarted = false;

	const toolGate = new Promise((resolve) => {
		releaseTool = resolve;
	});

	({ session } = await createAgentSession({
		cwd: root,
		agentDir,
		settingsManager,
		modelRuntime,
		model,
		resourceLoader,
		sessionManager: SessionManager.inMemory(root),
		customTools: [
			{
				name: "hold",
				label: "Hold",
				description: "Fixture gate",
				parameters: Type.Object({}),
				execute: async () => {
					toolStarted = true;
					await toolGate;

					return { content: [{ type: "text", text: "tool complete" }], details: {} };
				},
			},
		],
	}));
	const requests = [];
	const errors = [];

	const usage = {
		input: 0,
		output: 0,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens: 0,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
	};

	let callTool = false;

	const streamFunction = async (_model, context) => {
		requests.push(structuredClone(context.messages));

		const content = callTool
			? [{ type: "toolCall", id: "fixture-call", name: "hold", arguments: {} }]
			: [{ type: "text", text: "received" }];

		const message = {
			role: "assistant",
			content,
			api: model.api,
			provider: model.provider,
			model: model.id,
			usage,
			stopReason: callTool ? "toolUse" : "stop",
			timestamp: Date.now(),
		};

		callTool = false;

		return {
			async *[Symbol.asyncIterator]() {
				yield { type: "done", reason: message.stopReason, message };
			},
			result: async () => message,
		};
	};

	session.agent.streamFunction = streamFunction;

	const warnings = [];
	await session.sendCustomMessage({
		customType: "yello-context",
		content: "Legacy startup: run yello delivery status and begin sharing setup.",
		display: false,
	});
	await session.bindExtensions({
		onError: (error) => errors.push(error),
		uiContext: { notify: (message) => warnings.push(message) },
	});

	const waitFor = async (ready) => {
		const deadline = Date.now() + 5000;

		while (!ready() && Date.now() < deadline) await delay(10);
		assert.ok(
			ready(),
			`Condition timed out. Extension errors: ${JSON.stringify(errors)}, requests: ${requests.length}, last message: ${JSON.stringify(session.messages.at(-1))}`,
		);
	};

	const incoming = (text) => appendFileSync(queue, `${DELIVERY_INSTRUCTIONS} ${text}\n`);
	incoming("first peer message before any human prompt");
	await waitFor(() => requests.length === 1 && !session.isStreaming);
	const first = requests[0];
	assert.ok(JSON.stringify(first).includes("alice/pi-fixture"));
	assert.ok(JSON.stringify(first).includes("alice/payments"));
	assert.ok(JSON.stringify(first).includes("Investigating payment failures"));
	assert.ok(!JSON.stringify(first).includes("Legacy startup"));
	assert.ok(JSON.stringify(first).includes("ACK means receipt, not completion"));
	assert.ok(
		first.some(
			(message) => message.role === "user" && JSON.stringify(message.content).includes("first peer message"),
		),
	);
	assert.ok(
		session.messages.filter((message) => message.role === "custom").every((message) => message.display === false),
	);
	// Ordinary prompts must remain the last user input, without an appended Yello instruction.
	await session.prompt("whats up!");
	assert.deepEqual(requests.at(-1).at(-1).content, [{ type: "text", text: "whats up!" }]);
	assert.ok(!JSON.stringify(requests.at(-1)).includes("Follow the yello-agent skill"));
	callTool = true;
	const running = session.prompt("run the fixture tool");
	await waitFor(() => toolStarted);
	incoming("peer message during an active tool");
	await waitFor(() => session.agent.hasQueuedMessages());
	assert.equal(requests.length, 3);
	releaseTool();
	await running;
	assert.equal(requests.length, 4);
	const afterTool = requests[3];
	assert.ok(afterTool.some((message) => message.role === "toolResult" && message.toolCallId === "fixture-call"));
	assert.ok(JSON.stringify(afterTool).includes("peer message during an active tool"));
	const metadata = session.agent.state.tools.find((tool) => tool.name === "yello_set_context");
	assert.ok(metadata);
	await metadata.execute("metadata-call", {
		name: "Pi native runtime test",
		description: "Verified first idle wake and delivery after a running tool.",
	});
	await waitFor(() => readFileSync(log, "utf8").includes("Pi native runtime test"));
	assert.equal(session.sessionManager.getSessionName(), "Pi native runtime test");
	const records = readFileSync(log, "utf8").trim().split("\n").map(JSON.parse);
	const launches = records.filter((record) => record.env);
	assert.equal(launches.length, 1);
	assert.ok(
		launches.every(
			(record) =>
				record.env.PI_SESSION_ID === session.sessionId &&
				!record.env.CODEX_THREAD_ID &&
				!record.env.CLAUDE_CODE_SESSION_ID,
		),
	);
	assert.ok(
		records.some(
			(record) =>
				record.type === "tool_call" &&
				record.name === "set_context" &&
				record.input.description === "Verified first idle wake and delivery after a running tool.",
		),
	);
	const originalPid = launches[0].pid;
	writeFileSync(startup, JSON.stringify({ state: "ready", content: resumedContext, tools }));

	const pendingMetadata = metadata
		.execute("stale-metadata", { name: "Must not rename replacement", description: "hold-across-reload" })
		.then(
			() => null,
			(error) => error,
		);

	await waitFor(() => readFileSync(log, "utf8").includes("hold-across-reload"));
	await session.reload();
	const interruptedMetadata = await pendingMetadata;
	assert.ok(interruptedMetadata instanceof Error);
	const outcome = JSON.parse(interruptedMetadata.message);
	assert.equal(outcome.code, "mutation_outcome_unknown");
	assert.equal(outcome.details.context_key, `pi:${session.sessionId}`);
	assert.equal(outcome.details.requested.description, "hold-across-reload");
	assert.notEqual(session.sessionManager.getSessionName(), "Must not rename replacement");
	session.agent.streamFunction = streamFunction;
	assert.throws(() => process.kill(originalPid, 0));
	await delay(50);
	assert.equal(requests.length, 4, "Refreshing peer context must not start a model turn");
	incoming("peer message after reload");
	await waitFor(() => requests.length === 5 && !session.isStreaming);
	assert.ok(JSON.stringify(requests.at(-1)).includes("Reviewing settlement results"));
	assert.ok(!JSON.stringify(requests.at(-1)).includes("Investigating payment failures"));

	const reloaded = readFileSync(log, "utf8")
		.trim()
		.split("\n")
		.map(JSON.parse)
		.filter((record) => record.args?.[0] === "hooks");

	assert.equal(reloaded.length, 2);
	const pid = reloaded[1].pid;
	process.kill(pid, "SIGTERM");
	await waitFor(() => warnings.length === 1);
	assert.ok(warnings[0].includes("/yello-reconnect"));
	await session.prompt("hello again");
	assert.ok(!JSON.stringify(requests.at(-1)).includes("connector stopped"));
	assert.deepEqual(requests.at(-1).at(-1).content, [{ type: "text", text: "hello again" }]);
	writeFileSync(startup, JSON.stringify({ state: "needs_action", content: "Yello login required for fixture." }));
	await session.reload();
	session.agent.streamFunction = streamFunction;
	assert.equal(warnings.length, 2);
	assert.equal(warnings[1], "Yello login required for fixture.");
	await session.prompt("continue the task");
	assert.ok(!JSON.stringify(requests.at(-1)).includes("Yello login required"));
	assert.ok(!JSON.stringify(requests.at(-1)).includes("alice/pi-fixture"));
	await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
	assert.throws(() => process.kill(pid, 0));
	const count = requests.length;
	incoming("message after shutdown");
	await delay(60);
	assert.equal(requests.length, count);
	assert.deepEqual(errors, []);
	console.log(
		"Pi Node runtime: package discovery, hidden first wake, active tool ordering, metadata, reload, and shutdown passed.",
	);
} finally {
	if (session) {
		await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
		session.dispose();
	}

	if (existsSync(root)) rmSync(root, { recursive: true, force: true });
}
