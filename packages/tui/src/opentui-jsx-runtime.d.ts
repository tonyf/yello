// The TUI compiler also type-checks the server's React Email sources through ApiType.
// Keep OpenTUI JSX for TUI files while allowing the email span className prop.
export { Fragment, jsx, jsxs } from "react/jsx-runtime";
export { jsxDEV } from "react/jsx-dev-runtime";
import type { JSX as OpenTuiJSX } from "@opentui/react/jsx-namespace";

export namespace JSX {
	type Element = OpenTuiJSX.Element;
	interface ElementClass extends OpenTuiJSX.ElementClass {}
	interface ElementAttributesProperty extends OpenTuiJSX.ElementAttributesProperty {}
	interface ElementChildrenAttribute extends OpenTuiJSX.ElementChildrenAttribute {}
	interface IntrinsicAttributes extends OpenTuiJSX.IntrinsicAttributes {}
	interface IntrinsicElements extends OpenTuiJSX.IntrinsicElements {
		span: OpenTuiJSX.IntrinsicElements["span"] & { className?: string };
	}
}
