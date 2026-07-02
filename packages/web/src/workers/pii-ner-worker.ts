/**
 * Worker entry for the rampart NER classifier so on-device PII inference never
 * blocks the chat UI. Bundled by Vite via `?worker&url` (see lib/pii-guard.ts);
 * rampart's guard constructs the `Worker` from that URL itself.
 */
import { registerNerWorker, type WorkerMessagePort } from "@nationaldesignstudio/rampart/worker";

registerNerWorker(self as unknown as WorkerMessagePort);
