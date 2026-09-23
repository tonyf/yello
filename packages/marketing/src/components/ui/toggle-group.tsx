import * as React from "react";

/**
 * Marketing-owned single-select toggle group. Radiogroup semantics with the
 * same `data-slot` attributes the landing stylesheet targets. No dependency on
 * the application's component library.
 */

type ToggleGroupProps = {
	type?: "single";
	value: string;
	onValueChange?: (value: string) => void;
	spacing?: number;
	className?: string;
	children?: React.ReactNode;
	"aria-label"?: string;
};

const ToggleGroupContext = React.createContext<{
	value: string;
	onValueChange: (value: string) => void;
}>({ value: "", onValueChange: () => {} });

export function ToggleGroup({ value, onValueChange, spacing = 2, className, children, ...props }: ToggleGroupProps) {
	return (
		<div
			role="radiogroup"
			data-slot="toggle-group"
			data-spacing={spacing}
			style={{ display: "flex", alignItems: "center", gap: `${spacing * 0.25}rem` }}
			className={className}
			{...props}
		>
			<ToggleGroupContext.Provider value={{ value, onValueChange: (next) => onValueChange?.(next) }}>
				{children}
			</ToggleGroupContext.Provider>
		</div>
	);
}

type ToggleGroupItemProps = {
	value: string;
	className?: string;
	children?: React.ReactNode;
};

export function ToggleGroupItem({ value, className, children }: ToggleGroupItemProps) {
	const group = React.useId();
	const { value: selected, onValueChange } = React.useContext(ToggleGroupContext);
	const pressed = selected === value;

	return (
		<label
			data-state={pressed ? "on" : "off"}
			data-slot="toggle-group-item"
			className={[
				"inline-flex shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-full px-3 py-0 text-sm font-medium whitespace-nowrap transition-colors outline-none select-none has-disabled:pointer-events-none has-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
				className,
			]
				.filter(Boolean)
				.join(" ")}
		>
			<input
				type="radio"
				name={group}
				value={value}
				checked={pressed}
				onChange={() => onValueChange(value)}
				className="sr-only"
			/>
			{children}
		</label>
	);
}
