import type { ColumnDef } from "@tanstack/react-table";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, test } from "vitest";
import { DataTable } from "@/components/ui/data-table";

type Person = { id: string; name: string };

const people: Person[] = [
	{ id: "c", name: "Charlie" },
	{ id: "a", name: "Alice" },
	{ id: "b", name: "Bob" },
];

const columns: ColumnDef<Person>[] = [
	{
		id: "select",
		cell: ({ row }) => (
			<input
				type="checkbox"
				aria-label={`Select ${row.original.name}`}
				checked={row.getIsSelected()}
				onChange={row.getToggleSelectedHandler()}
			/>
		),
	},
	{
		accessorKey: "name",
		header: ({ column }) => (
			<button type="button" onClick={() => column.toggleSorting(false)}>
				Sort by name
			</button>
		),
	},
];

// Runs with the same annotation-mode compiler as the application. The table
// must keep reading its mutable row model after each state update.
test("keeps sorting, pagination, selection, and filtering reactive", () => {
	render(
		<DataTable columns={columns} data={people} pageSize={2} getRowId={(person) => person.id}>
			{(table) => (
				<input
					aria-label="Filter names"
					onChange={(event) => table.getColumn("name")?.setFilterValue(event.target.value)}
				/>
			)}
		</DataTable>,
	);

	const rows = () =>
		within(screen.getByRole("table"))
			.getAllByRole("row")
			.slice(1)
			.map((row) => row.textContent);

	expect(rows()).toEqual(["Charlie", "Alice"]);
	fireEvent.click(screen.getByRole("button", { name: "Sort by name" }));
	expect(rows()).toEqual(["Alice", "Bob"]);
	fireEvent.click(screen.getByRole("checkbox", { name: "Select Alice" }));
	expect(screen.getByText("1 of 3 row(s) selected.")).toBeInTheDocument();
	fireEvent.click(screen.getByRole("button", { name: "Go to next page" }));
	expect(rows()).toEqual(["Charlie"]);
	expect(screen.getByText("Page 2 of 2")).toBeInTheDocument();
	fireEvent.click(screen.getByRole("button", { name: "Go to previous page" }));
	expect(screen.getByRole("checkbox", { name: "Select Alice" })).toBeChecked();
	fireEvent.change(screen.getByRole("textbox", { name: "Filter names" }), { target: { value: "Bob" } });
	expect(rows()).toEqual(["Bob"]);
	expect(screen.getByText("0 of 1 row(s) selected.")).toBeInTheDocument();
	fireEvent.change(screen.getByRole("textbox", { name: "Filter names" }), { target: { value: "missing" } });
	expect(screen.getByText("No results.")).toBeInTheDocument();
});
