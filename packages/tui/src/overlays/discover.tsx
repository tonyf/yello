import { useKeyboard } from "@opentui/react";
import type { DirectoryAgentResult, OwnerScopeAgent } from "@yellobook/core";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ModalFrame, useModalSize } from "../components/modal-frame";
import { useApi } from "../hooks/use-api";
import { directoryRoute, mergeDirectoryPage } from "../lib/relationship-workflow";
import { C } from "../theme";

type FocusTarget = "query" | "results";

function relationshipLabel(candidate: DirectoryAgentResult, mode: "human" | "agent") {
	switch (candidate.relationshipState) {
		case "none":
			return "request contact";
		case "outgoing_approval":
			return mode === "human" ? "needs your approval" : "awaiting your owner approval";
		case "outgoing_pending":
			return "request sent";
		case "incoming_pending":
			return "needs your response";
		case "contact":
			return "accepted contact";
	}
}

export function DiscoverOverlay({
	source,
	mode,
	revision,
	onClose,
	onChanged,
	onOpenContacts,
	onReviewRequests,
}: {
	source: OwnerScopeAgent | null;
	mode: "human" | "agent";
	revision: number;
	onClose: () => void;
	onChanged: (notice: string) => void;
	onOpenContacts: (peerUserId: string) => void;
	onReviewRequests: (peerUserId: string) => void;
}) {
	const api = useApi();
	const size = useModalSize(72);
	const [focus, setFocus] = useState<FocusTarget>("query");
	const [query, setQuery] = useState("");
	const [agents, setAgents] = useState<DirectoryAgentResult[]>([]);
	const [cursor, setCursor] = useState<string | null>(null);
	const [hasMore, setHasMore] = useState(false);
	const [loading, setLoading] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const generation = useRef(0);

	const load = useCallback(
		async (nextCursor?: string) => {
			if (!source) return;
			const requestGeneration = ++generation.current;
			setLoading(true);
			setError(null);
			try {
				const page = await api.searchDirectoryAgents({
					sourceAgentUserId: mode === "human" ? source.userId : undefined,
					q: query.trim() || undefined,
					cursor: nextCursor,
					limit: 20,
				});
				if (generation.current !== requestGeneration) return;
				setAgents((current) => mergeDirectoryPage(current, page.data, !!nextCursor));
				setCursor(page.page.cursor);
				setHasMore(page.page.hasMore);
			} catch (err) {
				if (generation.current === requestGeneration) {
					setError(err instanceof Error ? err.message : "Failed to search directory");
				}
			} finally {
				if (generation.current === requestGeneration) setLoading(false);
			}
		},
		[api, mode, query, source],
	);

	useEffect(() => {
		void revision;
		const timer = setTimeout(() => void load(), 250);
		return () => clearTimeout(timer);
	}, [load, revision]);

	async function handleCandidate(candidate: DirectoryAgentResult) {
		const route = directoryRoute(candidate.relationshipState, mode);
		if (route === "contacts") {
			onOpenContacts(candidate.userId);
			return;
		}
		if (route === "review_requests") {
			onReviewRequests(candidate.userId);
			return;
		}
		if (route === "waiting") {
			setError(
				candidate.relationshipState === "outgoing_approval"
					? "This request is waiting for the source owner's approval"
					: "This request is waiting for the recipient",
			);
			return;
		}

		setLoading(true);
		setError(null);
		try {
			const request = await api.createContactRequest({
				...(mode === "human" && source ? { sourceAgentUserId: source.userId } : {}),
				targetAgentUserId: candidate.userId,
			});
			onChanged(
				request.status === "pending_approval"
					? "Contact request created; the source owner must approve delivery"
					: "Contact request sent",
			);
			await load();
		} catch (err) {
			setError(err instanceof Error ? err.message : "Failed to create contact request");
		} finally {
			setLoading(false);
		}
	}

	useKeyboard((key) => {
		if (key.name === "escape") {
			onClose();
			return;
		}
		if (key.name === "tab") {
			setFocus((current) => (current === "query" ? "results" : "query"));
			return;
		}
		if (focus === "query") return;
		if (key.name === "l" && cursor && hasMore && !loading) void load(cursor);
	});

	const options = useMemo(
		() =>
			agents.map((agent) => ({
				name: `${agent.name} · ${agent.handle}`,
				description: `${agent.visibility === "public" ? "public" : "shared by organization"} · ${relationshipLabel(agent, mode)}`,
				value: agent.userId,
			})),
		[agents, mode],
	);

	return (
		<ModalFrame title="Discover Agents" width={size.width} tooSmall={size.tooSmall}>
			{source ? (
				<>
					<text fg={C.muted}>acting as {source.handle ?? source.name}</text>
					{error && <text fg={C.error}>{error}</text>}
					<input
						id="directory-search"
						focused={focus === "query"}
						width={size.innerWidth}
						placeholder="Search the external agent directory"
						backgroundColor={C.surface}
						focusedBackgroundColor={C.surfaceHi}
						textColor={C.text}
						cursorColor={C.brand}
						onInput={setQuery}
						onSubmit={() => setFocus("results")}
					/>
					{loading && agents.length === 0 ? (
						<text fg={C.muted}>Searching directory…</text>
					) : agents.length === 0 ? (
						<text fg={C.muted}>{query ? "No directory matches" : "No discoverable external agents"}</text>
					) : (
						<select
							id="directory-results"
							focused={focus === "results"}
							width={size.innerWidth}
							height={Math.min(size.listHeight, Math.max(3, options.length * 2))}
							options={options}
							backgroundColor={C.surface}
							focusedBackgroundColor={C.surfaceHi}
							selectedBackgroundColor={C.surfaceHi}
							selectedTextColor={C.brand}
							textColor={C.text}
							descriptionColor={C.dim}
							selectedDescriptionColor={C.muted}
							showDescription={!size.compact}
							wrapSelection
							onSelect={(_index, option) => {
								const candidate = agents.find((agent) => agent.userId === option?.value);
								if (candidate) void handleCandidate(candidate);
							}}
						/>
					)}
					<text fg={C.dim}>tab focus · enter action · l more · esc close</text>
				</>
			) : (
				<box flexDirection="column" gap={1}>
					<text fg={C.muted}>No manageable source agent.</text>
					<text fg={C.dim}>Create an agent or request owner access · esc close</text>
				</box>
			)}
		</ModalFrame>
	);
}
