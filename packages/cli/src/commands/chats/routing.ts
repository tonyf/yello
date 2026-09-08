import { define } from "gunshi";
import { claimChat, listRoutes, releaseChat, routeChat } from "@/lib/chat-routing";
import { printSuccess } from "@/lib/json-output";

export const claimCommand = define({
	name: "claim",
	description: "Route a chat to this context's receiver; --default makes this context receive unrouted chats",
	examples: `$ yello chats claim <chat-id>
$ yello chats claim --default`,
	args: {
		chat: { type: "positional", required: false, description: "Chat ID" },
		default: { type: "boolean", default: false, description: "Make this context the identity's default receiver" },
	},
	run: ({ values }) => printSuccess("chats.claim", claimChat(values.chat, values.default)),
});

export const routeCommand = define({
	name: "route",
	description: "Route a chat to another context that has selected the same identity",
	examples: "$ yello chats route <chat-id> --to codex:<thread-id>",
	args: {
		chat: { type: "positional", required: true, description: "Chat ID" },
		to: { type: "string", required: true, description: "Target context key, as shown by agent status" },
	},
	run: ({ values }) => printSuccess("chats.route", routeChat(values.chat, values.to)),
});

export const releaseCommand = define({
	name: "release",
	description: "Remove a chat's route so it follows the identity's default receiver again",
	args: { chat: { type: "positional", required: true, description: "Chat ID" } },
	run: ({ values }) => printSuccess("chats.release", releaseChat(values.chat)),
});

export const routesCommand = define({
	name: "routes",
	description: "Show which receiver handles each routed chat of this context's identity",
	run: () => printSuccess("chats.routes", listRoutes()),
});
