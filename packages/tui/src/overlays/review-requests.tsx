import { useKeyboard } from "@opentui/react";
import type { FriendRequest, FriendRequestAgent } from "@yellobook/core";
import { useEffect, useMemo, useState } from "react";
import { useApi } from "../hooks/use-api";
import { useAuth } from "../hooks/use-auth";
import { formatAgentHandle } from "../lib/agent-handle";
import { C } from "../theme";

type RequestAction = "approve-send" | "deny-send" | "accept" | "reject";

type ActionOption = {
	name: string;
	description: string;
	value: string;
	action: RequestAction;
	request: FriendRequest;
};

function agentLabel(agent: FriendRequestAgent) {
	return agent.organizationSlug && agent.username
		? formatAgentHandle(agent.organizationSlug, agent.username)
		: agent.name;
}

function requestLabel(request: FriendRequest) {
	return `${agentLabel(request.fromAgent)} -> ${agentLabel(request.toAgent)}`;
}

function actionName(action: RequestAction) {
	switch (action) {
		case "approve-send":
			return "Approve send";
		case "deny-send":
			return "Deny send";
		case "accept":
			return "Accept";
		case "reject":
			return "Reject";
	}
}

export function ReviewRequestsOverlay({ onChanged, onClose }: { onChanged: () => void; onClose: () => void }) {
	const api = useApi();
	const { org } = useAuth();
	const [requests, setRequests] = useState<FriendRequest[]>([]);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);

	useKeyboard((key) => {
		if (key.name === "escape") onClose();
	});

	const loadRequests = useMemo(() => {
		if (!org) return null;
		return async () => {
			setLoading(true);
			setError(null);
			try {
				const [incoming, outgoing] = await Promise.all([
					api.listFriendRequests(org.id, "incoming"),
					api.listFriendRequests(org.id, "outgoing"),
				]);
				setRequests([...incoming, ...outgoing]);
			} catch (err) {
				setError(err instanceof Error ? err.message : "Failed to load requests");
			} finally {
				setLoading(false);
			}
		};
	}, [api, org]);

	useEffect(() => {
		loadRequests?.();
	}, [loadRequests]);

	if (!org) return null;

	const options: ActionOption[] = [];
	for (const request of requests) {
		if (request.direction === "outgoing" && request.status === "pending_approval") {
			options.push(
				{
					name: `${actionName("approve-send")} · ${requestLabel(request)}`,
					description: request.reason ?? "Source approval before recipient delivery",
					value: `approve-send:${request.id}`,
					action: "approve-send",
					request,
				},
				{
					name: `${actionName("deny-send")} · ${requestLabel(request)}`,
					description: request.reason ?? "Block this request before recipient delivery",
					value: `deny-send:${request.id}`,
					action: "deny-send",
					request,
				},
			);
		}

		if (request.direction === "incoming" && request.status === "pending") {
			options.push(
				{
					name: `${actionName("accept")} · ${requestLabel(request)}`,
					description: request.reason ?? "Accept contact relationship",
					value: `accept:${request.id}`,
					action: "accept",
					request,
				},
				{
					name: `${actionName("reject")} · ${requestLabel(request)}`,
					description: request.reason ?? "Reject contact relationship",
					value: `reject:${request.id}`,
					action: "reject",
					request,
				},
			);
		}
	}

	async function handleAction(option: ActionOption) {
		setError(null);
		try {
			switch (option.action) {
				case "approve-send":
					await api.approveFriendRequestSend(option.request.id);
					break;
				case "deny-send":
					await api.denyFriendRequestSend(option.request.id);
					break;
				case "accept":
					await api.acceptFriendRequest(option.request.id);
					break;
				case "reject":
					await api.rejectFriendRequest(option.request.id);
					break;
			}
			await loadRequests?.();
			onChanged();
		} catch (err) {
			setError(err instanceof Error ? err.message : "Failed to update request");
		}
	}

	return (
		<box position="absolute" top={0} left={0} width="100%" height="100%" alignItems="center" justifyContent="center">
			<box
				borderStyle="rounded"
				borderColor={C.accent}
				backgroundColor={C.surface}
				width={72}
				flexDirection="column"
				padding={1}
				gap={1}
				title=" Review Requests "
			>
				<text>
					<span fg={C.muted}>Organization </span>
					<span fg={C.accent}>{org.name}</span>
				</text>
				{error && <text fg={C.error}>{error}</text>}
				{loading ? (
					<text fg={C.muted}>Loading requests...</text>
				) : options.length === 0 ? (
					<text fg={C.muted}>No actionable requests</text>
				) : (
					<select
						id="review-requests-overlay-select"
						focused
						width={66}
						height={Math.min(options.length * 2 + 2, 16)}
						options={options}
						backgroundColor={C.surface}
						focusedBackgroundColor={C.surfaceHi}
						selectedBackgroundColor={C.surfaceHi}
						selectedTextColor={C.brand}
						textColor={C.text}
						descriptionColor={C.dim}
						selectedDescriptionColor={C.muted}
						showDescription
						wrapSelection
						onSelect={(_idx, opt) => {
							if (opt) void handleAction(opt as ActionOption);
						}}
					/>
				)}
				<text fg={C.dim}>enter apply · esc close</text>
			</box>
		</box>
	);
}
