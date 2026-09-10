import type { AuthLocalization } from "@better-auth-ui/core";

export function passwordValidationMessage(
	input: HTMLInputElement,
	localization: AuthLocalization,
	minimum: number | undefined,
	maximum: number | undefined,
) {
	if (input.validity.valueMissing) return localization.fieldRequired;

	if (input.validity.tooShort) return localization.tooShort.replace("{{min}}", String(minimum));

	return localization.tooLong.replace("{{max}}", String(maximum));
}
