/** Keyed FIFO with a retained iterator so dequeues do not repeatedly scan deleted Map entries. */
export class PendingQueue<T> {
	private readonly entries = new Map<string, T>();
	private cursor?: MapIterator<[string, T]>;
	private head?: [string, T];
	get size() {
		return this.entries.size;
	}
	get(key: string) {
		return this.entries.get(key);
	}
	set(key: string, value: T) {
		if (!this.entries.size) this.cursor = undefined;

		if (this.head?.[0] === key) this.head = [key, value];
		this.entries.set(key, value);
	}
	delete(key: string) {
		if (this.head?.[0] === key) this.head = undefined;
		this.entries.delete(key);
	}
	first() {
		return (this.head ??= (this.cursor ??= this.entries.entries()).next().value);
	}
}
