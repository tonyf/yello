import type { AuthType } from "@server/features/auth";
import type { RequestIdVariables } from "hono/request-id";

export type AppEnv = {
	Variables: AuthType & RequestIdVariables;
};
