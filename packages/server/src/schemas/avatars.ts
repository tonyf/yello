import { z } from "zod";

export const AvatarUploadBody = z.object({
	file: z.file(),
});

export const AvatarResponse = z.object({
	image: z.string(),
});
