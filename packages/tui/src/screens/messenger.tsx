import { type ChildProcess, spawn } from "node:child_process";
import { useKeyboard } from "@opentui/react";
import type { Agent, Chat } from "@yellobook/core";
import { useCallback, useEffect, useMemo, useState } from "react";
import { BottomBar, TopBar } from "../components/layout";
import { useApi } from "../hooks/use-api";
import { useAuth } from "../hooks/use-auth";
import { BecomeAgentOverlay } from "../overlays/become-agent";
import { CommandPalette } from "../overlays/command-palette";
import { CreateAgentOverlay } from "../overlays/create-agent";
import { OrgSwitcherOverlay } from "../overlays/org-switcher";
import { ReviewRequestsOverlay } from "../overlays/review-requests";
import { AgentsPane } from "../panes/agents-pane";
import { ChatsPane } from "../panes/chats-pane";
import { MessagesPane } from "../panes/messages-pane";
import type { FocusedPane, Overlay } from "../types";

const PANE_ORDER: FocusedPane[] = ["agents", "chats", "messages"];

type RuntimeState = {
	process: ChildProcess | null;
	status: "starting" | "running" | "stopped" | "error";
	instanceId?: string;
	error?: string;
};

function formatRuntimeState(state: RuntimeState) {
	return state.instanceId ? `${state.status} ${state.instanceId.slice(0, 8)}` : state.status;
}

export function MessengerScreen({ onSignOut }: { onSignOut: () => void }) {
	const api = useApi();
	const auth = useAuth();
	const myUserId = auth.session?.user.id ?? "";
	const isAgentMode = !!auth.actingAsAgent;

	const [agents, setAgents] = useState<Agent[]>([]);
	const [chats, setChats] = useState<Chat[]>([]);
	const [selectedAgent, setSelectedAgent] = useState<Agent | null>(null);
	const [selectedChat, setSelectedChat] = useState<Chat | null>(null);
	const [focusedPane, setFocusedPane] = useState<FocusedPane>("agents");
	const [overlay, setOverlay] = useState<Overlay>(null);
	const [runtimeStates, setRuntimeStates] = useState<Record<string, RuntimeState>>({});

	const runtimeStatuses = useMemo(
		() =>
			Object.fromEntries(
				Object.entries(runtimeStates).map(([agentId, state]) => [agentId, formatRuntimeState(state)]),
			),
		[runtimeStates],
	);
	const selectedRuntimeState = selectedAgent ? runtimeStates[selectedAgent.userId] : null;
	const selectedRuntimeStatus = selectedRuntimeState?.status ?? null;
	const hasRunningRuntimes = useMemo(
		() => Object.values(runtimeStates).some((state) => state.status === "running" || state.status === "starting"),
		[runtimeStates],
	);

	const refreshData = useCallback(() => {
		if (!auth.org) return;
		const orgId = auth.org.id;

		api.listChats(orgId)
			.then(setChats)
			.catch(() => {});

		if (isAgentMode && auth.actingAsAgent) {
			api.listAgents(orgId)
				.then(setAgents)
				.catch(() => {});
		} else {
			api.listAgents(orgId)
				.then((result) => {
					setAgents(result);
					if (result.length > 0 && !selectedAgent) {
						setSelectedAgent(result[0] ?? null);
					}
				})
				.catch(() => {});
		}
	}, [auth.org, auth.actingAsAgent, api, selectedAgent, isAgentMode]);

	useEffect(() => {
		refreshData();
	}, [refreshData]);

	const filteredChats = useMemo(() => {
		if (isAgentMode) {
			return chats;
		}
		if (!selectedAgent) return [];
		return chats.filter((c) => c.userAId === selectedAgent.userId || c.userBId === selectedAgent.userId);
	}, [isAgentMode, chats, selectedAgent]);

	function returnToSelf() {
		api.restoreUserToken();
		auth.setActingAsAgent(null);
		api.getSession()
			.then((session) => {
				if (session) auth.setSession(session);
			})
			.catch(() => {});
		refreshData();
	}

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

		if (focusedPane !== "messages" && key.name === "q") {
			if (auth.actingAsAgent) {
				returnToSelf();
			} else {
				api.signOut().then(() => {
					auth.setSession(null);
					auth.setOrg(null);
					onSignOut();
				});
			}
			return;
		}

		if (key.name === "n" && focusedPane !== "messages" && auth.session && auth.org) {
			const orgId = auth.org.id;
			if (isAgentMode) {
				// In agent mode, can't auto-create -- need a peer selected in chats
			} else if (selectedAgent) {
				api.createChat({
					organizationId: orgId,
					userAId: auth.session.user.id,
					userBId: selectedAgent.userId,
				})
					.then((result) => {
						api.listChats(orgId)
							.then(setChats)
							.catch(() => {});
						api.getChatDetail(result.id)
							.then((chat) => {
								setSelectedChat(chat);
								setFocusedPane("messages");
							})
							.catch(() => {});
					})
					.catch(() => {});
			}
		}
	});

	function handleAgentSelect(agent: Agent) {
		setSelectedAgent(agent);
		setSelectedChat(null);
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
			case "become-agent":
				setOverlay({ name: "become-agent" });
				break;
			case "return-to-self":
				setOverlay(null);
				returnToSelf();
				break;
			case "switch-org":
				setOverlay({ name: "org-switcher" });
				break;
			case "review-requests":
				setOverlay({ name: "review-requests" });
				break;
			case "new-chat":
				if (!isAgentMode && selectedAgent && auth.session && auth.org) {
					setOverlay(null);
					const orgId = auth.org.id;
					api.createChat({
						organizationId: orgId,
						userAId: auth.session.user.id,
						userBId: selectedAgent.userId,
					})
						.then((result) => {
							api.listChats(orgId)
								.then(setChats)
								.catch(() => {});
							api.getChatDetail(result.id)
								.then((chat) => {
									setSelectedChat(chat);
									setFocusedPane("messages");
								})
								.catch(() => {});
						})
						.catch(() => {});
				}
				break;
			case "launch-agent":
				setOverlay(null);
				if (selectedAgent) launchAgentRuntime(selectedAgent);
				break;
			case "stop-agent":
				setOverlay(null);
				if (selectedAgent) stopAgentRuntime(selectedAgent.userId);
				break;
			case "launch-team":
				setOverlay(null);
				launchTeamRuntimes();
				break;
			case "stop-team":
				setOverlay(null);
				stopTeamRuntimes();
				break;
			case "sign-out":
				api.signOut().then(() => {
					auth.setSession(null);
					auth.setOrg(null);
					onSignOut();
				});
				break;
		}
	}

	function launchAgentRuntime(agent: Agent) {
		if (!auth.org) return;
		const command = process.env.YELLO_TUI_AGENT_COMMAND;
		if (!command) {
			setRuntimeStates((current) => ({
				...current,
				[agent.userId]: { process: null, status: "error", error: "Set YELLO_TUI_AGENT_COMMAND" },
			}));
			return;
		}
		if (runtimeStates[agent.userId]?.status === "running" || runtimeStates[agent.userId]?.status === "starting")
			return;

		const instanceId = crypto.randomUUID();
		setRuntimeStates((current) => ({
			...current,
			[agent.userId]: { process: null, status: "starting", instanceId },
		}));

		api.createApiKeyForAgent(agent.memberId)
			.then((key) => {
				const child = spawn(command, {
					shell: true,
					stdio: "ignore",
					env: {
						...process.env,
						YELLO_AUTH_TOKEN: key,
						YELLO_AGENT_NAME: agent.name,
						YELLO_AGENT_USERNAME: agent.username ?? "",
						YELLO_AGENT_USER_ID: agent.userId,
						YELLO_RUNTIME_INSTANCE_ID: instanceId,
						YELLO_ORG_ID: auth.org?.id ?? "",
						YELLO_ORG_NAME: auth.org?.name ?? "",
						YELLO_SERVER_URL: api.baseUrl,
					},
				});

				setRuntimeStates((current) => ({
					...current,
					[agent.userId]: { process: child, status: "running", instanceId },
				}));
				child.on("exit", (code) => {
					setRuntimeStates((current) => ({
						...current,
						[agent.userId]: {
							process: null,
							status: code === 0 || code === null ? "stopped" : "error",
							instanceId,
							...(code && code !== 0 ? { error: `exit ${code}` } : {}),
						},
					}));
				});
				child.on("error", (error) => {
					setRuntimeStates((current) => ({
						...current,
						[agent.userId]: { process: null, status: "error", instanceId, error: error.message },
					}));
				});
			})
			.catch((error) => {
				setRuntimeStates((current) => ({
					...current,
					[agent.userId]: {
						process: null,
						status: "error",
						instanceId,
						error: error instanceof Error ? error.message : "Failed to mint agent token",
					},
				}));
			});
	}

	function stopAgentRuntime(agentUserId: string) {
		const runtime = runtimeStates[agentUserId];
		runtime?.process?.kill();
		setRuntimeStates((current) => ({
			...current,
			[agentUserId]: { process: null, status: "stopped", instanceId: runtime?.instanceId },
		}));
	}

	function launchTeamRuntimes() {
		for (const agent of agents) {
			launchAgentRuntime(agent);
		}
	}

	function stopTeamRuntimes() {
		for (const [agentUserId, runtime] of Object.entries(runtimeStates)) {
			if (runtime.status === "running" || runtime.status === "starting") {
				runtime.process?.kill();
				setRuntimeStates((current) => ({
					...current,
					[agentUserId]: { process: null, status: "stopped", instanceId: runtime.instanceId },
				}));
			}
		}
	}

	function handleAgentCreated() {
		setOverlay(null);
		refreshData();
	}

	function handleAgentBecame() {
		setOverlay(null);
		setSelectedAgent(null);
		setSelectedChat(null);
		setAgents([]);
		setChats([]);
		refreshData();
	}

	function handleOrgSwitched() {
		setOverlay(null);
		setSelectedAgent(null);
		setSelectedChat(null);
		setAgents([]);
		setChats([]);
		refreshData();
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
						isActingAsAgent={isAgentMode}
						selectedAgentRuntimeStatus={selectedRuntimeStatus}
						agentCount={agents.length}
						hasRunningRuntimes={hasRunningRuntimes}
					/>
				);
			case "create-agent":
				return <CreateAgentOverlay onCreated={handleAgentCreated} onClose={handleOverlayClose} />;
			case "become-agent":
				return <BecomeAgentOverlay agents={agents} onBecame={handleAgentBecame} onClose={handleOverlayClose} />;
			case "org-switcher":
				return <OrgSwitcherOverlay onSwitched={handleOrgSwitched} onClose={handleOverlayClose} />;
			case "review-requests":
				return <ReviewRequestsOverlay onChanged={refreshData} onClose={handleOverlayClose} />;
		}
	}

	const actingAs = auth.actingAsAgent;
	const chatsPaneTitle = isAgentMode ? "Chats" : selectedAgent ? `Chats · ${selectedAgent.name}` : "Chats";

	const chatsEmptyMessage = isAgentMode ? "No chats yet" : selectedAgent ? "No chats yet" : "Select an agent";

	const bottomHint = actingAs
		? `acting as ${actingAs.name} · q return to self · tab pane · ctrl+k commands`
		: `tab pane · ctrl+k commands · n new chat · q sign out${
				selectedRuntimeState ? ` · runtime ${formatRuntimeState(selectedRuntimeState)}` : ""
			}`;

	return (
		<box flexGrow={1} flexDirection="column">
			<TopBar />
			<box flexGrow={1} flexDirection="row">
				<AgentsPane
					agents={agents}
					selectedAgent={selectedAgent}
					onSelect={handleAgentSelect}
					focused={!overlay && focusedPane === "agents"}
					orgSlug={auth.org?.slug}
					runtimeStatuses={runtimeStatuses}
				/>
				<ChatsPane
					chats={filteredChats}
					selectedChat={selectedChat}
					onSelect={handleChatSelect}
					focused={!overlay && focusedPane === "chats"}
					myUserId={myUserId}
					title={chatsPaneTitle}
					emptyMessage={chatsEmptyMessage}
					orgSlug={auth.org?.slug}
				/>
				<MessagesPane
					chat={selectedChat}
					focused={!overlay && focusedPane === "messages"}
					publishAgentPresence={isAgentMode}
					myUserId={myUserId}
					orgSlug={auth.org?.slug}
				/>
			</box>
			<BottomBar hint={bottomHint} />
			{renderOverlay()}
		</box>
	);
}
