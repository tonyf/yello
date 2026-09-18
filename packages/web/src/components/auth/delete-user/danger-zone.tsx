import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";
import { DeleteAccount } from "./delete-account";

export type DangerZoneProps = {
	className?: string;
};

/**
 * Renders the danger zone heading and {@link DeleteAccount}.
 * Registered as a `securityCard` by `deleteUserPlugin()`; gate by registering the plugin.
 */
export function DangerZone({
	className,
	...props
}: DangerZoneProps & Omit<ComponentProps<"div">, "children" | "className">) {
	return (
		<div className={cn("flex w-full flex-col", className)} {...props}>
			<DeleteAccount />
		</div>
	);
}
