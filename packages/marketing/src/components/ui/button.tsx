import * as React from "react";

/**
 * Marketing-owned button. Same `data-slot`/`data-variant`/`data-size` API the
 * landing stylesheet targets, but no dependency on the application's component
 * library — restyle here freely.
 */
type ButtonProps = React.ComponentProps<"button"> & {
	variant?: "default" | "ghost";
	size?: "default" | "sm" | "lg" | "icon" | "icon-sm";
	asChild?: boolean;
};

const base =
	"inline-flex shrink-0 items-center justify-center rounded-full border border-transparent font-medium whitespace-nowrap transition-colors outline-none select-none disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4";

const variants = {
	default: "bg-primary text-primary-foreground hover:bg-primary/80",
	ghost: "hover:bg-muted hover:text-foreground",
} satisfies Record<string, string>;

const sizes = {
	default: "h-9 gap-1.5 px-3 text-sm has-data-[icon=inline-end]:pr-2.5",
	sm: "h-8 gap-1 px-3 text-sm has-data-[icon=inline-end]:pr-2",
	lg: "h-10 gap-1.5 px-4 text-sm has-data-[icon=inline-end]:pr-3",
	icon: "size-9",
	"icon-sm": "size-8",
} satisfies Record<string, string>;

export function Button({ className, variant = "default", size = "default", asChild = false, ...props }: ButtonProps) {
	const classes = [base, variants[variant], sizes[size], className].filter(Boolean).join(" ");

	if (asChild) {
		type ClonedChildProps = {
			className?: string;
			"data-slot"?: string;
			"data-variant"?: string;
			"data-size"?: string;
		};

		// SAFETY: asChild call sites in this package always pass a single anchor element;
		// Children.only throws otherwise, and the clone only adds data-* attributes plus className.
		const child = React.Children.only(props.children) as React.ReactElement<ClonedChildProps>;
		const { children: _ignored, ...rest } = props;

		return React.cloneElement(child, {
			...rest,
			"data-slot": "button",
			"data-variant": variant,
			"data-size": size,
			className: [classes, child.props.className].filter(Boolean).join(" "),
		});
	}

	return <button data-slot="button" data-variant={variant} data-size={size} className={classes} {...props} />;
}
