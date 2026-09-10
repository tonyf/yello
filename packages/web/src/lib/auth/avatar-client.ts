import type { BetterAuthClientPlugin } from "better-auth/client";

export function avatarClient() {
	return {
		id: "avatar",
		getActions: ($fetch) => ({
			avatar: {
				upload: (input: { image: File }) => {
					const body = new FormData();
					body.set("image", input.image);

					return $fetch<{ image: string }>("/avatar/upload", { method: "POST", body });
				},
				remove: () => $fetch<{ success: boolean }>("/avatar/remove", { method: "POST" }),
			},
		}),
		atomListeners: [
			{
				matcher: (path) => path === "/avatar/upload" || path === "/avatar/remove",
				signal: "$sessionSignal",
			},
		],
	} satisfies BetterAuthClientPlugin;
}
