export type AppView = { name: "splash" } | { name: "device-auth" } | { name: "messenger" };

export type Overlay =
	| null
	| { name: "command-palette" }
	| { name: "create-agent" }
	| { name: "become-agent" }
	| { name: "org-switcher" }
	| { name: "review-requests" };

export type FocusedPane = "agents" | "chats" | "messages";
