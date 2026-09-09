import { normalizeUsername, Username } from "@server/protocol/username";
import { z } from "zod";

export const ReservationUsername = Username.transform(normalizeUsername).pipe(Username);

export const ReservedSignupBody = z.object({
	name: z.string().trim().min(1).max(200),
	email: z.email(),
	password: z.string().min(8).max(128),
});
