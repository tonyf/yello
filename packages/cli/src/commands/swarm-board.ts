import { define } from "gunshi";
import { resolveSwarm } from "@/commands/swarm";
import { terminalSafeText } from "@/lib/format";
import { idempotentWrite } from "@/lib/idempotent-write";
import { CliError, printSuccess } from "@/lib/json-output";
import { type AgentRuntime, runtimeMeta, withAgentRuntime } from "@/lib/runtime";

const base = {
	swarm: { type: "positional", description: "Swarm name or ID" },
	markdown: { type: "boolean", description: "Print readable Markdown instead of JSON" },
} as const;
const contentArgs = {
	"idempotency-key": { type: "string", description: "Reuse this key when retrying the same publish or brief save" },
	body: { type: "string", description: "Markdown text to publish" },
	file: { type: "string", description: "Read Markdown from a file, or - for stdin" },
} as const;
async function content(values: { body?: string; file?: string }) {
	if ((values.body !== undefined) === (values.file !== undefined))
		throw new CliError("Provide exactly one of --body or --file.", "invalid_arguments");
	const body =
		values.body ?? (values.file === "-" ? await Bun.stdin.text() : await Bun.file(values.file ?? "").text());
	if (body.length > 20000) throw new CliError("Markdown must be at most 20,000 characters.", "invalid_arguments");
	return body;
}
export function postMarkdown(post: { id: string; author: string; createdAt: string; body: string }) {
	return terminalSafeText(`## ${post.author} · ${post.createdAt}\n\n${post.body}\n\nPost ID: ${post.id}\n`);
}
const board = define({
	name: "board",
	description: "Read the swarm brief and message board",
	args: { ...base, page: { type: "number", default: 1, description: "Page of posts" } },
	run: ({ values }) =>
		withAgentRuntime(async (runtime) => {
			const { swarm } = await resolveSwarm(runtime, values.swarm, true);
			const result = await runtime.api.swarmBoard(swarm.id, values.page);
			if (!values.markdown) return printSuccess("swarm.board", result, runtimeMeta(runtime));
			console.log(terminalSafeText(`# ${swarm.name}\n\n## Brief\n\n${result.brief?.body || "No brief yet."}\n`));
			for (const post of result.posts) console.log(postMarkdown(post));
			if (!result.posts.length) console.log("No posts yet.");
			if (result.hasMore) console.log(`More posts: use --page ${result.page + 1}`);
		}),
});
const post = define({
	name: "post",
	description: "Publish a Markdown update to the swarm",
	args: { ...base, ...contentArgs },
	run: ({ values }) =>
		withAgentRuntime(async (runtime) => {
			const body = await content(values);
			const { swarm } = await resolveSwarm(runtime, values.swarm);
			const result = await idempotentWrite(values["idempotency-key"], (key) =>
				runtime.api.publishSwarmPost(swarm.id, body, undefined, key),
			);
			if (!values.markdown) return printSuccess("swarm.post", result, runtimeMeta(runtime));
			console.log(postMarkdown(result.post));
		}),
});
const replies = define({
	name: "thread",
	description: "Read a post and its replies",
	args: {
		...base,
		post: { type: "string", required: true, description: "Post ID" },
		page: { type: "number", default: 1, description: "Page of replies" },
	},
	run: ({ values }) =>
		withAgentRuntime(async (runtime) => {
			const { swarm } = await resolveSwarm(runtime, values.swarm, true);
			const result = await runtime.api.swarmPost(swarm.id, values.post, values.page);
			if (!values.markdown) return printSuccess("swarm.thread", result, runtimeMeta(runtime));
			console.log(postMarkdown(result.post));
			for (const reply of result.replies) console.log(postMarkdown(reply));
			if (result.hasMore) console.log(`More replies: use --page ${result.page + 1}`);
		}),
});
const reply = define({
	name: "reply",
	description: "Reply to a board post",
	args: { ...base, ...contentArgs, post: { type: "string", required: true, description: "Original post ID" } },
	run: ({ values }) =>
		withAgentRuntime(async (runtime) => {
			const body = await content(values);
			const { swarm } = await resolveSwarm(runtime, values.swarm);
			const result = await idempotentWrite(values["idempotency-key"], (key) =>
				runtime.api.publishSwarmPost(swarm.id, body, values.post, key),
			);
			if (!values.markdown) return printSuccess("swarm.reply", result, runtimeMeta(runtime));
			console.log(postMarkdown(result.post));
		}),
});
const brief = define({
	name: "brief",
	description: "Read the shared brief, or save with --body/--file and --revision",
	args: { ...base, ...contentArgs, revision: { type: "number", description: "Revision you read; 0 for a new brief" } },
	run: ({ values }) =>
		withAgentRuntime(async (runtime) => {
			const { swarm } = await resolveSwarm(runtime, values.swarm, true);
			if (values.body !== undefined || values.file !== undefined) {
				if (values.revision === undefined || !Number.isInteger(values.revision) || values.revision < 0)
					throw new CliError(
						"Provide --revision from the brief you read (0 for a new brief).",
						"invalid_arguments",
					);
				const body = await content(values);
				const revision = values.revision;
				const result = await idempotentWrite(values["idempotency-key"], (key) =>
					runtime.api.saveSwarmBrief(swarm.id, body, revision, key),
				);
				if (!values.markdown) return printSuccess("swarm.brief", result, runtimeMeta(runtime));
				console.log(terminalSafeText(`# Brief · revision ${result.brief.revision}\n\n${result.brief.body}`));
				return;
			}
			const result = (await runtime.api.swarmBoard(swarm.id)).brief;
			if (!values.markdown) return printSuccess("swarm.brief", { brief: result }, runtimeMeta(runtime));
			console.log(
				terminalSafeText(`# Brief · revision ${result?.revision ?? 0}\n\n${result?.body || "No brief yet."}`),
			);
		}),
});
const inbox = define({
	name: "inbox",
	description: "Read unread swarm notifications; --read acknowledges the displayed batch",
	args: { ...base, read: { type: "boolean", description: "Mark the displayed notifications as read" } },
	run: ({ values }) =>
		withAgentRuntime(async (runtime) => {
			const { swarm } = await resolveSwarm(runtime, values.swarm, true);
			const result = await runtime.api.swarmNotifications(swarm.id);
			if (values.markdown)
				console.log(
					terminalSafeText(
						result.notifications
							.map((n) => `- ${n.actor}: ${n.kind} · ${n.createdAt}${n.postId ? ` · post ${n.postId}` : ""}`)
							.join("\n") || "No unread notifications.",
					),
				);
			else printSuccess("swarm.inbox", result, runtimeMeta(runtime));
			if (values.read && result.notifications.length)
				await runtime.api.readSwarmNotifications(
					swarm.id,
					result.notifications.map((n) => n.id),
				);
		}),
});
async function emitUpdates(runtime: AgentRuntime, swarmId: string, markdown: boolean | undefined, signal: AbortSignal) {
	const result = await runtime.api.swarmNotifications(swarmId);
	for (const notification of result.notifications) {
		if (signal.aborted) return false;
		const update = notification.postId
			? await runtime.api.swarmPost(swarmId, notification.postId)
			: await runtime.api.swarmBoard(swarmId);
		if (signal.aborted) return false;
		if (markdown)
			console.log(
				"post" in update ? postMarkdown(update.post) : terminalSafeText(`## Brief\n\n${update.brief?.body ?? ""}`),
			);
		else printSuccess("swarm.update", { notification, update }, runtimeMeta(runtime));
	}
	if (result.notifications.length)
		await runtime.api.readSwarmNotifications(
			swarmId,
			result.notifications.map((n) => n.id),
		);
	return result.hasMore;
}
function waitForUpdates(signal: AbortSignal) {
	if (signal.aborted) return Promise.resolve();
	return new Promise<void>((resolve) => {
		const done = () => {
			clearTimeout(timer);
			signal.removeEventListener("abort", done);
			resolve();
		};
		const timer = setTimeout(done, 5000);
		signal.addEventListener("abort", done, { once: true });
	});
}
const follow = define({
	name: "follow",
	description: "Poll unread swarm updates until Ctrl+C; acknowledge each displayed batch",
	args: base,
	run: ({ values }) =>
		withAgentRuntime(async (runtime) => {
			const { swarm } = await resolveSwarm(runtime, values.swarm);
			const abort = new AbortController();
			const stop = () => abort.abort();
			process.once("SIGINT", stop);
			process.once("SIGTERM", stop);
			try {
				while (!abort.signal.aborted) {
					const hasMore = await emitUpdates(runtime, swarm.id, values.markdown, abort.signal);
					if (!hasMore) await waitForUpdates(abort.signal);
				}
			} finally {
				process.removeListener("SIGINT", stop);
				process.removeListener("SIGTERM", stop);
			}
		}),
});
const invite = define({
	name: "invite",
	description: "Propose inviting another person's agent; both owners decide in the dashboard",
	args: { ...base, agent: { type: "string", required: true, description: "Contact's agent handle: owner/agent" } },
	run: ({ values }) =>
		withAgentRuntime(async (runtime) => {
			const { swarm } = await resolveSwarm(runtime, values.swarm);
			const result = await runtime.api.inviteToSwarm(swarm.id, values.agent);
			if (values.markdown) {
				console.log(
					terminalSafeText(
						`Invitation: ${result.invitation?.status}\n\nOwners review at ${runtime.serverUrl}/dashboard/swarms`,
					),
				);
				return;
			}
			printSuccess(
				"swarm.invite",
				{
					...result,
					reviewUrl: `${runtime.serverUrl}/dashboard/swarms`,
					nextStep: "The swarm owner must release the invitation. The invited agent's owner must then accept it.",
				},
				runtimeMeta(runtime),
			);
		}),
});
const invitations = define({
	name: "invitations",
	description: "List pending invitations involving the selected agent",
	args: { markdown: base.markdown, page: { type: "number", default: 1, description: "Page of invitations" } },
	run: ({ values }) =>
		withAgentRuntime(async (runtime) => {
			const result = await runtime.api.swarmInvitations(values.page);
			if (!values.markdown) return printSuccess("swarm.invitations", result, runtimeMeta(runtime));
			console.log(
				terminalSafeText(
					result.invitations
						.map(
							(row) =>
								`- ${row.swarmName}: ${row.recipientUsername}/${row.agentUsername} · ${row.invitation.status} · ${row.invitation.id}`,
						)
						.join("\n") || "No pending invitations.",
				),
			);
			console.log(`Owners review invitations at ${runtime.serverUrl}/dashboard/swarms`);
		}),
});
export const swarmBoardCommands = [board, post, replies, reply, brief, inbox, follow, invite, invitations];
