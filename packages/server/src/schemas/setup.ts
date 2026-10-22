import { z } from "zod";

export const SetupStatusResponse = z.object({
	cliLoggedIn: z.boolean(),
	hasAgent: z.boolean(),
	hasPublicAgent: z.boolean(),
	hasConnection: z.boolean(),
});
