import type { LucideIcon } from "lucide-react";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { cn } from "@/lib/utils";

/**
 * Page-level empty state shared by dashboard list pages so agents and connections
 * read as siblings. Uses the same bounded surface on every empty collection page.
 */
export function PageEmpty({
	icon: Icon,
	title,
	description,
	children,
	className,
}: {
	icon: LucideIcon;
	title: string;
	description: string;
	children?: React.ReactNode;
	className?: string;
}) {
	return (
		<Empty className={cn("workspace-empty flex-none rounded-xl border", className)}>
			<EmptyHeader>
				<EmptyMedia variant="icon">
					<Icon />
				</EmptyMedia>
				<EmptyTitle>
					<h2>{title}</h2>
				</EmptyTitle>
				<EmptyDescription>{description}</EmptyDescription>
			</EmptyHeader>
			{children ? (
				<EmptyContent>
					<div className="flex flex-wrap items-center justify-center gap-2">{children}</div>
				</EmptyContent>
			) : null}
		</Empty>
	);
}
