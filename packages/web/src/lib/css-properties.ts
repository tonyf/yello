import type { CSSProperties } from "react";

/** Inline styles with CSS custom properties used by UI components. */
export type CustomCSSProperties = CSSProperties & Record<`--${string}`, string | number | undefined>;

export function customStyle(style: CustomCSSProperties): CSSProperties {
	return style;
}
