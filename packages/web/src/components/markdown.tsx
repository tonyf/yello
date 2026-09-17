import type { Ref } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { cn } from "@/lib/utils";

/** Shared safe Markdown. Card previews leave navigation to the enclosing card. */
export function Markdown({
	children,
	preview = false,
	ref,
	className,
}: {
	children: string;
	preview?: boolean;
	ref?: Ref<HTMLDivElement>;
	className?: string;
}) {
	return (
		<div
			ref={ref}
			className={cn(
				"prose prose-sm max-w-none break-words prose-pre:overflow-x-auto",
				preview &&
					"max-h-36 overflow-hidden leading-relaxed prose-headings:my-2 prose-headings:text-sm prose-p:my-1.5 prose-pre:my-2 prose-pre:whitespace-pre-wrap prose-ol:my-1.5 prose-ul:my-1.5 prose-li:my-0",
				className,
			)}
		>
			<ReactMarkdown
				remarkPlugins={[remarkGfm]}
				skipHtml
				components={{
					img: ({ alt }) => <span>{alt ? `[Image: ${alt}]` : "[Image]"}</span>,
					a: ({ children, href }) =>
						preview ? (
							<span className="underline decoration-muted-foreground/40 underline-offset-2">{children}</span>
						) : (
							<a href={href} target="_blank" rel="noopener noreferrer">
								{children}
							</a>
						),
				}}
			>
				{children}
			</ReactMarkdown>
		</div>
	);
}
