import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const require = createRequire(import.meta.resolve("@earendil-works/pi-coding-agent"));

const { createJiti } = require("jiti");

const { PiConnection } = await createJiti(import.meta.url).import("../../../../skill/extensions/pi-connection.ts");

const root = mkdtempSync(join(tmpdir(), "yello-pi-receipts-"));

const wrapper = join(root, "connector");

const log = join(root, "calls.jsonl");

writeFileSync(log, "");

writeFileSync(
	wrapper,
	`#!${process.execPath}
const fs = require("node:fs"), readline = require("node:readline");
const contextKey = "pi:" + process.env.PI_SESSION_ID;
const calls = new Map();
const result = (call, data) => console.log(JSON.stringify({type:"tool_result",contextKey,id:call.id,result:data}));
console.log(JSON.stringify({type:"context",contextKey,state:"ready",content:"ready"}));
readline.createInterface({input:process.stdin}).on("line", line => {
 const call = JSON.parse(line);
 fs.appendFileSync(${JSON.stringify(log)}, line + "\\n");
 if (call.type === "tool_call") {
  calls.set(call.id, call);
  if (call.input.content === "slow") setTimeout(() => result(call, {ok:true,data:{request_id:call.input.request_id}}), 46000);
  if (call.input.content === "crash") process.exit(0);
 }
 if (call.type === "tool_cancel") {
  const original = calls.get(call.id);
  setTimeout(() => result(original, {ok:false,error:{code:"delivery_outcome_unknown",message:"Inspect original chat",details:{request_id:original.input.request_id,chat_id:original.input.chat_id}}}), 100);
 }
}).on("close", () => process.exit(0));
`,
	{ mode: 0o755 },
);

process.env.YELLO_BIN = wrapper;

const connection = new PiConnection(
	"original-session",
	root,
	undefined,
	() => {},
	() => {},
);

const chatId = "00000000-0000-4000-8000-000000000001";

try {
	await connection.started;
	const slow = await connection.callTool("send_message", { chat_id: chatId, content: "slow" });
	assert.equal(slow.ok, true, "A multi-leg tool may finish after the former 45 second aggregate deadline");
	const abort = new AbortController();
	const cancelled = connection.callTool("send_message", { chat_id: chatId, content: "cancel" }, abort.signal);
	await delay(30);
	abort.abort();
	const result = await cancelled;
	assert.equal(result.error.code, "delivery_outcome_unknown");
	assert.equal(result.error.details.chat_id, chatId);
	assert.ok(result.error.details.request_id);
	const crashed = await connection.callTool("send_message", { peer_handle: "bob/agent", content: "crash" });
	assert.equal(crashed.error.code, "mutation_outcome_unknown");
	assert.equal(crashed.error.details.context_key, "pi:original-session");
	assert.equal(crashed.error.details.requested.peer_handle, "bob/agent");

	const sent = readFileSync(log, "utf8")
		.trim()
		.split("\n")
		.map(JSON.parse)
		.find((call) => call.input?.content === "crash");

	assert.equal(crashed.error.details.requested.request_id, sent.input.request_id);
	console.log("Pi receipt runtime: slow completion, cancellation, and child-exit receipts passed.");
} finally {
	await connection.close();
	rmSync(root, { recursive: true, force: true });
}
