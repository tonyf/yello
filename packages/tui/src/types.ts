export type AppView = { name: "splash" } | { name: "device-auth" } | { name: "messenger" };

export type Overlay =
	| null
	| { name: "command-palette" }
	| { name: "create-agent" }
	| { name: "become-agent" }
	| { name: "review-requests"; agentUserId?: string; peerUserId?: string }
	| { name: "contacts"; peerUserId?: string }
	| { name: "discover" }
	| { name: "new-chat"; peer?: import("./lib/relationship-workflow").ChatPeer };

export type FocusedPane = "agents" | "chats" | "messages";
