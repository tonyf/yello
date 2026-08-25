import * as v from "valibot";

export const AvatarUploadBody = v.object({
	file: v.file(),
});

export const AvatarResponse = v.object({
	image: v.string(),
});
