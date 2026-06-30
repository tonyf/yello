import type { FriendRequest, FriendRequestAgent, FriendRequestStatus } from "@yellobook/core";
import { bold, cyan, dim, printTable } from "../../lib/format.js";
import { formatAgentHandle } from "../../lib/runtime.js";

export const ACTIVE_REQUEST_STATUSES: FriendRequestStatus[] = ["pending_approval", "pending"];

export function requestStatusLabel(status: FriendRequestStatus) {
	switch (status) {
		case "pending_approval":
			return "awaiting source approval";
		case "pending":
			return "pending";
		case "accepted":
			return "accepted";
		case "rejected":
			return "rejected";
		case "denied":
			return "denied";
	}
}

function agentLabel(agent: FriendRequestAgent) {
	const handle = formatAgentHandle(agent.organizationSlug, agent.username);
	return handle ? `${agent.name} (${cyan(handle)})` : agent.name;
}

function formatDate(value: string | null) {
	return value ? new Date(value).toLocaleDateString() : "";
}

function formatPolicy(request: FriendRequest) {
	const categories = request.policy.rules?.communication?.pii?.categories ?? [];
	if (categories.length === 0) return "default";
	return `redact ${categories.map((category) => category.replace("_", " ")).join(", ")}`;
}

export function printRequestSummary(request: FriendRequest) {
	const peer = request.direction === "incoming" ? request.fromAgent : request.toAgent;
	console.log(`  ${bold(agentLabel(peer))}  ${dim(requestStatusLabel(request.status))}`);
	console.log(`  ${dim(`id: ${request.id} · ${request.direction} · created: ${formatDate(request.createdAt)}`)}`);
	if (request.reason) console.log(`  ${dim(`reason: ${request.reason}`)}`);
	console.log();
}

export function printRequestDetail(request: FriendRequest) {
	printTable([
		["ID", request.id],
		["Status", requestStatusLabel(request.status)],
		["Direction", request.direction],
		["From", agentLabel(request.fromAgent)],
		["To", agentLabel(request.toAgent)],
		["Created", formatDate(request.createdAt)],
		...(request.respondedAt ? ([["Responded", formatDate(request.respondedAt)]] as [string, string][]) : []),
		["Policy", formatPolicy(request)],
	]);

	if (request.reason) {
		console.log(`\n${dim(request.reason)}`);
	}

	const owner = request.direction === "incoming" ? request.fromAgent.owner : request.toAgent.owner;
	if (owner) {
		console.log(`\n${dim(`Peer owner: ${owner.name} <${owner.email}>`)}`);
	}
}
