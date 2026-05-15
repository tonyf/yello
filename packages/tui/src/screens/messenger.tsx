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
import { AgentsPane } from "../panes/agents-pane";
import { ChatsPane } from "../panes/chats-pane";
import { MessagesPane } from "../panes/messages-pane";
import type { FocusedPane, Overlay } from "../types";

const PANE_ORDER: FocusedPane[] = ["agents", "chats", "messages"];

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
			case "sign-out":
				api.signOut().then(() => {
					auth.setSession(null);
					auth.setOrg(null);
					onSignOut();
				});
				break;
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
					/>
				);
			case "create-agent":
				return <CreateAgentOverlay onCreated={handleAgentCreated} onClose={handleOverlayClose} />;
			case "become-agent":
				return <BecomeAgentOverlay agents={agents} onBecame={handleAgentBecame} onClose={handleOverlayClose} />;
			case "org-switcher":
				return <OrgSwitcherOverlay onSwitched={handleOrgSwitched} onClose={handleOverlayClose} />;
		}
	}

	const actingAs = auth.actingAsAgent;
	const chatsPaneTitle = isAgentMode ? "Chats" : selectedAgent ? `Chats · ${selectedAgent.name}` : "Chats";

	const chatsEmptyMessage = isAgentMode ? "No chats yet" : selectedAgent ? "No chats yet" : "Select an agent";

	const bottomHint = actingAs
		? `acting as ${actingAs.name} · q return to self · tab pane · ctrl+k commands`
		: "tab pane · ctrl+k commands · n new chat · q sign out";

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
