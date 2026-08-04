import { type ChildProcess, spawn } from "node:child_process";
import { useKeyboard } from "@opentui/react";
import {
	type Chat,
	getPrivacyFilterStatus,
	listAgentConnections,
	type OwnerScopeAgent,
	startPrivacyFilterDaemon,
	stopPrivacyFilterDaemon,
} from "@yellobook/core";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BottomBar, TopBar } from "../components/layout";
import { useApi } from "../hooks/use-api";
import { useAuth } from "../hooks/use-auth";
import { privacyFilterHealthy } from "../lib/privacy-filter";
import { type ChatPeer, resolveActingSource } from "../lib/relationship-workflow";
import {
	formatRuntimeStatus,
	isRuntimeActive,
	type RuntimeStatusState,
	transitionRuntimeStatus,
} from "../lib/runtime-status";
import { computeUnread, nextUnreadChatId, type UnreadState } from "../lib/unread";
import { CommandPalette } from "../overlays/command-palette";
import { ContactsOverlay } from "../overlays/contacts";
import { CreateAgentOverlay } from "../overlays/create-agent";
import { DiscoverOverlay } from "../overlays/discover";
import { NewChatOverlay } from "../overlays/new-chat";
import { ReviewRequestsOverlay } from "../overlays/review-requests";
import { AgentsPane } from "../panes/agents-pane";
import { ChatsPane } from "../panes/chats-pane";
import { MessagesPane } from "../panes/messages-pane";
import type { FocusedPane, Overlay } from "../types";

const PANE_ORDER: FocusedPane[] = ["agents", "chats", "messages"];

type RuntimeState = RuntimeStatusState & {
	process: ChildProcess | null;
};

export function MessengerScreen({ onSignOut }: { onSignOut: () => void }) {
	const api = useApi();
	const auth = useAuth();

	const [agents, setAgents] = useState<OwnerScopeAgent[]>([]);
	const teamRuntimeAgents = agents;
	const [chats, setChats] = useState<Chat[]>([]);
	const [selectedAgent, setSelectedAgent] = useState<OwnerScopeAgent | null>(null);
	const actingSource = resolveActingSource({ actingAsAgent: null, selectedAgent });
	const myAgentId = actingSource?.agentId ?? "";
	const [selectedChat, setSelectedChat] = useState<Chat | null>(null);
	const [focusedPane, setFocusedPane] = useState<FocusedPane>("agents");
	const [overlay, setOverlay] = useState<Overlay>(null);
	const [runtimeStates, setRuntimeStates] = useState<Record<string, RuntimeState>>({});
	const [latestSeqNums, setLatestSeqNums] = useState<Record<string, number>>({});
	const [localReadCursors, setLocalReadCursors] = useState<Record<string, number>>({});
	const [unreadViewerId, setUnreadViewerId] = useState(myAgentId);
	const [privacyFilterOn, setPrivacyFilterOn] = useState(false);
	const [privacyFilterProcessRunning, setPrivacyFilterProcessRunning] = useState(false);
	const [privacyFilterNotice, setPrivacyFilterNotice] = useState<string | null>(null);
	const [relationshipRevision, setRelationshipRevision] = useState(0);
	const [workflowNotice, setWorkflowNotice] = useState<string | null>(null);
	const [workflowError, setWorkflowError] = useState<string | null>(null);
	const dataGenerationRef = useRef(0);

	useEffect(
		() => () => {
			dataGenerationRef.current += 1;
		},
		[],
	);

	// The privacy filter daemon is shared and externally managed (yello privacy-filter
	// start/stop can race this TUI), so its state is polled, not tracked.
	useEffect(() => {
		let cancelled = false;
		const refresh = () => {
			getPrivacyFilterStatus()
				.then((status) => {
					if (cancelled) return;
					setPrivacyFilterOn(status.healthy);
					setPrivacyFilterProcessRunning(status.pidAlive && status.pidMatchesState);
				})
				.catch(() => {});
		};
		refresh();
		const interval = setInterval(refresh, 15_000);
		return () => {
			cancelled = true;
			clearInterval(interval);
		};
	}, []);

	// Read cursors are per viewer; drop locally derived state when the acting identity changes.
	useEffect(() => {
		if (unreadViewerId === myAgentId) return;
		setUnreadViewerId(myAgentId);
		setLatestSeqNums({});
		setLocalReadCursors({});
	}, [myAgentId, unreadViewerId]);

	const runtimeStatuses = useMemo(
		() =>
			Object.fromEntries(
				Object.entries(runtimeStates).map(([agentId, state]) => [agentId, formatRuntimeStatus(state)]),
			),
		[runtimeStates],
	);
	const selectedRuntimeState = selectedAgent ? runtimeStates[selectedAgent.agentId] : null;
	const selectedRuntimeStatus = selectedRuntimeState?.status ?? null;
	const hasRunningRuntimes = useMemo(
		() => Object.values(runtimeStates).some((state) => isRuntimeActive(state)),
		[runtimeStates],
	);

	const unreadByChatId = useMemo(() => {
		const result: Record<string, UnreadState> = {};
		for (const chat of chats) {
			const cursor = localReadCursors[chat.id] ?? -1;
			result[chat.id] = computeUnread(latestSeqNums[chat.id], cursor >= 0 ? cursor : null);
		}
		return result;
	}, [chats, latestSeqNums, localReadCursors]);

	const handleChatRead = useCallback((chatId: string, seqNum: number) => {
		setLatestSeqNums((current) => ((current[chatId] ?? -1) >= seqNum ? current : { ...current, [chatId]: seqNum }));
		setLocalReadCursors((current) =>
			(current[chatId] ?? -1) >= seqNum ? current : { ...current, [chatId]: seqNum },
		);
	}, []);

	const refreshData = useCallback(() => {
		const generation = ++dataGenerationRef.current;
		const isCurrent = () => dataGenerationRef.current === generation;
		setWorkflowError(null);
		void (async () => {
			try {
				const result = await api.listOwnerScopeAgents();
				if (!isCurrent()) return;
				const manageable = result.filter((agent) => agent.canManage);
				setAgents(manageable);
				const source =
					selectedAgent && manageable.some((agent) => agent.agentId === selectedAgent.agentId)
						? selectedAgent
						: (manageable[0] ?? null);
				setSelectedAgent(source);
				const listedChats = await api.listChats();
				if (isCurrent()) setChats(listedChats);
			} catch (error) {
				if (!isCurrent()) return;
				setWorkflowError(error instanceof Error ? error.message : "Failed to load owned agents");
			}
		})();
	}, [api, selectedAgent]);

	const refreshRelationshipData = useCallback(
		(notice?: string) => {
			if (notice) setWorkflowNotice(notice);
			setWorkflowError(null);
			setRelationshipRevision((current) => current + 1);
			refreshData();
		},
		[refreshData],
	);

	useEffect(() => {
		refreshData();
	}, [refreshData]);

	const filteredChats = useMemo(() => {
		if (!selectedAgent) return [];
		return chats.filter((c) => c.agentAId === selectedAgent.agentId || c.agentBId === selectedAgent.agentId);
	}, [chats, selectedAgent]);

	useKeyboard((key) => {
		if (overlay) return;

		if (key.name === "tab") {
			setFocusedPane((current) => {
				const idx = PANE_ORDER.indexOf(current);
				const next = key.shift ? (idx - 1 + PANE_ORDER.length) % PANE_ORDER.length : (idx + 1) % PANE_ORDER.length;
				return PANE_ORDER[next] ?? "agents";
			});
			return;
		}

		if (key.ctrl && key.name === "k") {
			setOverlay({ name: "command-palette" });
			return;
		}

		if (focusedPane !== "messages" && key.name === "c") {
			setOverlay({ name: "contacts" });
			return;
		}

		if (focusedPane !== "messages" && (key.name === "d" || key.name === "/")) {
			setOverlay({ name: "discover" });
			return;
		}

		if (focusedPane !== "messages" && key.name === "q") {
			api.signOut().then(() => {
				auth.setSession(null);
				onSignOut();
			});
			return;
		}

		if (key.name === "u" && focusedPane !== "messages") {
			const targetId = nextUnreadChatId(
				filteredChats.map((c) => c.id),
				unreadByChatId,
				selectedChat?.id ?? null,
			);
			const target = targetId ? filteredChats.find((c) => c.id === targetId) : undefined;
			if (target) handleChatSelect(target);
			return;
		}

		if (key.name === "n" && focusedPane !== "messages" && auth.session) {
			setOverlay({ name: "new-chat" });
		}
	});

	function handleAgentSelect(agent: OwnerScopeAgent) {
		setSelectedAgent(agent);
		setSelectedChat(null);
		setWorkflowNotice(null);
		setWorkflowError(null);
	}

	function handleChatSelect(chat: Chat) {
		setSelectedChat(chat);
		setFocusedPane("messages");
	}

	function handleOverlayClose() {
		setOverlay(null);
	}

	function handleCommand(command: string) {
		switch (command) {
			case "create-agent":
				setOverlay({ name: "create-agent" });
				break;
			case "review-requests":
				setOverlay({ name: "review-requests" });
				break;
			case "contacts":
				setOverlay({ name: "contacts" });
				break;
			case "discover":
				setOverlay({ name: "discover" });
				break;
			case "new-chat":
				setOverlay({ name: "new-chat" });
				break;
			case "launch-agent":
				setOverlay(null);
				if (selectedAgent) launchAgentRuntime(selectedAgent);
				break;
			case "stop-agent":
				setOverlay(null);
				if (selectedAgent) stopAgentRuntime(selectedAgent.agentId);
				break;
			case "launch-team":
				setOverlay(null);
				launchTeamRuntimes();
				break;
			case "stop-team":
				setOverlay(null);
				stopTeamRuntimes();
				break;
			case "start-privacy-filter":
				setOverlay(null);
				setPrivacyFilterNotice("privacy filter starting…");
				startPrivacyFilterDaemon()
					.then(async () => {
						await privacyFilterHealthy(true);
						setPrivacyFilterNotice(null);
						setPrivacyFilterOn(true);
						setPrivacyFilterProcessRunning(true);
					})
					.catch((error: unknown) => {
						const message = error instanceof Error ? error.message : String(error);
						setPrivacyFilterNotice(`privacy filter: ${message.split("\n")[0]}`);
					});
				break;
			case "stop-privacy-filter":
				setOverlay(null);
				stopPrivacyFilterDaemon()
					.then(() => {
						setPrivacyFilterNotice(null);
						setPrivacyFilterOn(false);
						setPrivacyFilterProcessRunning(false);
					})
					.catch(() => {});
				break;
			case "sign-out":
				api.signOut().then(() => {
					auth.setSession(null);
					onSignOut();
				});
				break;
		}
	}

	function launchAgentRuntime(agent: OwnerScopeAgent) {
		const command = process.env.YELLO_TUI_AGENT_COMMAND;
		if (!command) {
			setRuntimeStates((current) => ({
				...current,
				[agent.agentId]: {
					process: null,
					...transitionRuntimeStatus({ type: "launch-rejected", error: "Set YELLO_TUI_AGENT_COMMAND" }),
				},
			}));
			return;
		}
		if (isRuntimeActive(runtimeStates[agent.agentId])) return;

		const connection = listAgentConnections().find((candidate) => candidate.linkedAgentId === agent.agentId);
		if (!connection) {
			setRuntimeStates((current) => ({
				...current,
				[agent.agentId]: {
					process: null,
					...transitionRuntimeStatus({
						type: "launch-rejected",
						error: "no approved Agent Auth runtime — run yello login --agent",
					}),
				},
			}));
			return;
		}

		const instanceId = crypto.randomUUID();
		setRuntimeStates((current) => ({
			...current,
			[agent.agentId]: { process: null, ...transitionRuntimeStatus({ type: "launch", instanceId }) },
		}));

		const child = spawn(command, {
			shell: true,
			stdio: "ignore",
			env: {
				...process.env,
				YELLO_AGENT_AUTH_ID: connection.authAgentId,
				YELLO_RUNTIME_INSTANCE_ID: instanceId,
				YELLO_SERVER_URL: api.baseUrl,
			},
		});

		setRuntimeStates((current) => ({
			...current,
			[agent.agentId]: { process: child, ...transitionRuntimeStatus({ type: "spawned", instanceId }) },
		}));
		child.on("exit", (code) => {
			setRuntimeStates((current) => ({
				...current,
				[agent.agentId]: { process: null, ...transitionRuntimeStatus({ type: "exited", code, instanceId }) },
			}));
		});
		child.on("error", (error) => {
			setRuntimeStates((current) => ({
				...current,
				[agent.agentId]: {
					process: null,
					...transitionRuntimeStatus({ type: "spawn-error", error: error.message, instanceId }),
				},
			}));
		});
	}

	function stopAgentRuntime(agentId: string) {
		const runtime = runtimeStates[agentId];
		runtime?.process?.kill();
		setRuntimeStates((current) => ({
			...current,
			[agentId]: {
				process: null,
				...transitionRuntimeStatus({ type: "stop", instanceId: runtime?.instanceId }),
			},
		}));
	}

	function launchTeamRuntimes() {
		for (const agent of teamRuntimeAgents) {
			launchAgentRuntime(agent);
		}
	}

	function stopTeamRuntimes() {
		for (const [agentId, runtime] of Object.entries(runtimeStates)) {
			if (isRuntimeActive(runtime)) {
				runtime.process?.kill();
				setRuntimeStates((current) => ({
					...current,
					[agentId]: {
						process: null,
						...transitionRuntimeStatus({ type: "stop", instanceId: runtime.instanceId }),
					},
				}));
			}
		}
	}

	function handleAgentCreated() {
		setOverlay(null);
		refreshData();
	}

	function handleChatCreated(chat: Chat, notice: string) {
		setSelectedChat(chat);
		setFocusedPane("messages");
		setOverlay(null);
		setWorkflowNotice(notice);
		setWorkflowError(null);
		setRelationshipRevision((current) => current + 1);
		refreshData();
	}

	function openNewChat(peer?: ChatPeer) {
		setOverlay({ name: "new-chat", peer });
	}

	function renderOverlay() {
		if (!overlay) return null;

		switch (overlay.name) {
			case "command-palette":
				return (
					<CommandPalette
						onSelect={handleCommand}
						onClose={handleOverlayClose}
						hasSelectedAgent={!!selectedAgent}
						hasActingSource={!!actingSource}
						selectedAgentRuntimeStatus={selectedRuntimeStatus}
						agentCount={teamRuntimeAgents.length}
						hasRunningRuntimes={hasRunningRuntimes}
						privacyFilterProcessRunning={privacyFilterProcessRunning}
					/>
				);
			case "create-agent":
				return <CreateAgentOverlay onCreated={handleAgentCreated} onClose={handleOverlayClose} />;
			case "review-requests":
				return (
					<ReviewRequestsOverlay
						agentId={overlay.agentId ?? actingSource?.agentId}
						peerAgentId={overlay.peerAgentId}
						mode="human"
						onChanged={() => refreshRelationshipData("Contact request updated")}
						onClose={handleOverlayClose}
					/>
				);
			case "contacts":
				return (
					<ContactsOverlay
						source={actingSource}
						focusPeerAgentId={overlay.peerAgentId}
						revision={relationshipRevision}
						onClose={handleOverlayClose}
						onStartChat={openNewChat}
						onChanged={refreshRelationshipData}
					/>
				);
			case "discover":
				return (
					<DiscoverOverlay
						source={actingSource}
						mode="human"
						revision={relationshipRevision}
						onClose={handleOverlayClose}
						onChanged={refreshRelationshipData}
						onOpenContacts={(peerAgentId) => setOverlay({ name: "contacts", peerAgentId })}
						onReviewRequests={(peerAgentId) =>
							setOverlay({ name: "review-requests", agentId: actingSource?.agentId, peerAgentId })
						}
					/>
				);
			case "new-chat":
				return (
					<NewChatOverlay
						source={actingSource}
						ownerScopeAgents={agents}
						mode="human"
						humanUserId={auth.session?.user.id ?? null}
						initialPeer={overlay.peer}
						onCreated={handleChatCreated}
						onClose={handleOverlayClose}
					/>
				);
		}
	}

	const paneAgents = agents;
	const chatsPaneTitle = actingSource ? `Chats · ${actingSource.name}` : "Chats";

	const chatsEmptyMessage = selectedAgent ? "No chats yet" : "Select an agent";

	const privacyFilterHint = privacyFilterNotice ?? (privacyFilterOn ? "pii filter on" : null);
	const readOnlyMessage = "Read-only · send messages from a delegated agent session";
	const navigationHint = `tab pane · ctrl+k commands · c contacts · d discover · n new chat · u next unread · q sign out${
		selectedRuntimeState ? ` · runtime ${formatRuntimeStatus(selectedRuntimeState)}` : ""
	}${privacyFilterHint ? ` · ${privacyFilterHint}` : ""}`;
	const bottomHint = workflowError
		? `error: ${workflowError} · ${navigationHint}`
		: workflowNotice
			? `${workflowNotice} · ${navigationHint}`
			: navigationHint;

	return (
		<box flexGrow={1} flexDirection="column">
			<TopBar />
			<box flexGrow={1} flexDirection="row">
				<AgentsPane
					agents={paneAgents}
					selectedAgent={actingSource}
					onSelect={handleAgentSelect}
					focused={!overlay && focusedPane === "agents"}
					runtimeStatuses={runtimeStatuses}
				/>
				<ChatsPane
					chats={filteredChats}
					selectedChat={selectedChat}
					onSelect={handleChatSelect}
					focused={!overlay && focusedPane === "chats"}
					participantAgentId={myAgentId}
					title={chatsPaneTitle}
					emptyMessage={chatsEmptyMessage}
					unreadByChatId={unreadByChatId}
				/>
				<MessagesPane
					chat={selectedChat}
					focused={!overlay && focusedPane === "messages"}
					publishAgentPresence={false}
					canSend={false}
					readOnlyMessage={readOnlyMessage}
					canPersistReadCursor={false}
					myAgentId={myAgentId}
					onRead={handleChatRead}
					onError={setWorkflowError}
				/>
			</box>
			<BottomBar hint={bottomHint} />
			{renderOverlay()}
		</box>
	);
}
