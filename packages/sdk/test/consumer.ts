// Typechecked by scripts/check-pack.ts against the packed tarball in a clean project.
import { API_KEY_SCOPES, Yello, YelloError } from "@yellobook/sdk";

const yello = new Yello({ apiKey: "yello_example" });

const { agents } = await yello.agents.list({ query: {} });

const name: string | undefined = agents[0]?.name;

// @ts-expect-error route types must survive packing instead of collapsing to any
const wrong: number | undefined = agents[0]?.name;

await yello.agents.update({ param: { agentId: "agent" }, json: { name: "Renamed" } });

// @ts-expect-error request bodies are checked against the route schema
await yello.agents.update({ param: { agentId: "agent" }, json: { unknown: true } });

for await (const event of yello.chats.stream({ param: { chatId: "chat" }, query: {} }, AbortSignal.timeout(1000)))
	event.cursor.toUpperCase();

const { deliveries } = await yello.events.publish({
	json: { event: { id: "msg-1", type: "gmail", key: "gmail-inbox", payload: { subject: "Hi" } } },
});

deliveries[0]?.deliveryId.toUpperCase();

// @ts-expect-error events carry an id, type, key, and payload
await yello.events.publish({ json: { event: { type: "gmail" } } });

try {
	await yello.chats.delete({ param: { chatId: "chat" } });
} catch (error) {
	if (error instanceof YelloError) error.status.toFixed();
}

export { API_KEY_SCOPES, name, wrong };
