import { define } from "gunshi";
import { changeChatRoute, defaultChats, listRoutes } from "@/lib/chat-routing";
import { CliError, printSuccess } from "@/lib/json-output";

export const claimCommand = define({
	name: "claim",
	description: "Pin a chat to this context's receiver",
	args: { chat: { type: "positional", required: true, description: "Chat UUID" } },
	run: ({ values, rest, positionals, commandPath }) => {
		if (rest.length || positionals.length > commandPath.length + 1)
			throw new CliError("Unexpected positional arguments.", "invalid_arguments");
		const { chat } = values;
		printSuccess("chats.claim", changeChatRoute({ kind: "claim", chat }));
	},
});
export const routeCommand = define({
	name: "route",
	description: "Route a chat to another context of the same identity",
	args: {
		chat: { type: "positional", required: true, description: "Chat UUID" },
		to: { type: "string", required: true, description: "Destination context key" },
	},
	run: ({ values, rest, positionals, commandPath }) => {
		if (rest.length || positionals.length > commandPath.length + 1)
			throw new CliError("Unexpected positional arguments.", "invalid_arguments");
		const { chat, to } = values;
		printSuccess("chats.route", changeChatRoute({ kind: "route", chat, to }));
	},
});
export const releaseCommand = define({
	name: "release",
	description: "Remove a chat's explicit route",
	args: { chat: { type: "positional", required: true, description: "Chat UUID" } },
	run: ({ values, rest, positionals, commandPath }) => {
		if (rest.length || positionals.length > commandPath.length + 1)
			throw new CliError("Unexpected positional arguments.", "invalid_arguments");
		const { chat } = values;
		printSuccess("chats.release", changeChatRoute({ kind: "release", chat }));
	},
});
export const defaultCommand = define({
	name: "default",
	description: "Receive this identity's unrouted chats in this context",
	run: ({ rest, positionals, commandPath }) => {
		if (rest.length || positionals.length > commandPath.length)
			throw new CliError("Unexpected positional arguments.", "invalid_arguments");
		printSuccess("chats.default", defaultChats());
	},
});
export const routesCommand = define({
	name: "routes",
	description: "List this identity's routes and default receiver",
	run: ({ rest, positionals, commandPath }) => {
		if (rest.length || positionals.length > commandPath.length)
			throw new CliError("Unexpected positional arguments.", "invalid_arguments");
		printSuccess("chats.routes", listRoutes());
	},
});
