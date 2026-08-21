import { define } from "gunshi";
import { renderHelp } from "../lib/usage.js";

/**
 * A command that only holds subcommands. gunshi prints nothing for a bare group,
 * so running one renders its own usage: the list of subcommands beneath it.
 */
export function defineGroup(group: { name: string; description: string; commands: { name?: string }[] }) {
	return define({
		name: group.name,
		description: group.description,
		subCommands: Object.fromEntries(group.commands.map((command) => [String(command.name), command])),
		run: (ctx) => {
			console.log(renderHelp(ctx));
		},
	});
}
