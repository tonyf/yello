import { useAuth } from "@better-auth-ui/react";
import { Eye, EyeOff } from "lucide-react";
import { InputGroupButton } from "@/components/ui/input-group";

export function PasswordVisibilityToggle({
	visible,
	onToggle,
	showTitle = false,
}: {
	visible: boolean;
	onToggle: () => void;
	showTitle?: boolean;
}) {
	const { localization } = useAuth();
	const label = visible ? localization.auth.hidePassword : localization.auth.showPassword;

	return (
		<InputGroupButton size="icon-xs" aria-label={label} title={showTitle ? label : undefined} onClick={onToggle}>
			{visible ? <EyeOff /> : <Eye />}
		</InputGroupButton>
	);
}
