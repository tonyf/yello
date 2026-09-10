export type { ApiType } from "@server/api/index";

export type AvatarPlugin = ReturnType<typeof import("@server/features/auth/avatar").avatarPlugin>;
