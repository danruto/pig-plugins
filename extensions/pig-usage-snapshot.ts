/**
 * Writes the current provider's usage report to a file that tools outside PiG can read, such as pb's
 * work-loop deciding whether a weekly or monthly allowance is nearly spent. After a turn it asks the
 * usage service (`usage:query:v1`) for a refreshed report, at most once per provider every five
 * minutes (one minute after a failed read), and writes `<provider>.json` under
 * `$PIG_USAGE_SNAPSHOT_DIR`, else `<agent directory>/usage`. The file keeps the schema, provider,
 * capture time (epoch milliseconds), and each bucket's id, label, unit, used, remaining, limit, period,
 * windowMinutes, and resetsAt (epoch milliseconds); account labels, metrics, and notes stay out.
 */
import { mkdir, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

type Context = {
	sessionManager: { getSessionId(): string };
	model?: { provider?: string } | undefined;
};
type Api = {
	on(event: string, handler: (event: unknown, ctx: Context) => unknown): void;
	events: { emit(channel: string, data: unknown): void };
};
type Snapshot = { providerId: string; body: string };
export type SnapshotOptions = {
	directory?: string;
	now?: () => number;
	intervalMs?: number;
	retryMs?: number;
	deadlineMs?: number;
};

const SCHEMA = "pig.usage-snapshot/1";
const PROVIDER = /^[A-Za-z0-9._-]{1,128}$/;
const TEXT_FIELDS = ["id", "label", "unit", "period"] as const;
const NUMBER_FIELDS = ["used", "remaining", "limit", "windowMinutes", "resetsAt"] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function keep(bucket: Record<string, unknown>): Record<string, string | number> {
	const kept: Record<string, string | number> = {};
	for (const field of TEXT_FIELDS) {
		const value = bucket[field];
		if (typeof value === "string") kept[field] = value;
	}
	for (const field of NUMBER_FIELDS) {
		const value = bucket[field];
		if (typeof value === "number" && Number.isFinite(value)) kept[field] = value;
	}
	return kept;
}

export function snapshotDirectory(env: NodeJS.ProcessEnv = process.env): string {
	const agent = env["PIG_CODING_AGENT_DIR"] || join(env["PIG_HOME"] || join(homedir(), ".pig"), "agent");
	return env["PIG_USAGE_SNAPSHOT_DIR"] || join(agent, "usage");
}

export function snapshotOf(result: unknown, now: number): Snapshot | undefined {
	if (!isRecord(result) || result["status"] !== "ready" || !isRecord(result["report"])) return undefined;
	const report = result["report"];
	const providerId = report["providerId"];
	if (typeof providerId !== "string" || !PROVIDER.test(providerId) || result["providerId"] !== providerId) return undefined;
	const buckets = Array.isArray(report["buckets"]) ? report["buckets"].filter(isRecord).map(keep) : [];
	const captured = report["capturedAt"];
	const capturedAt = typeof captured === "number" && Number.isFinite(captured) ? captured : now;
	return { providerId, body: `${JSON.stringify({ schema: SCHEMA, providerId, capturedAt, buckets }, null, 2)}\n` };
}

type Query = { providerId: string; signal: AbortSignal; deadlineMs: number };

function query(pi: Api, ctx: Context, { providerId, signal, deadlineMs }: Query): Promise<unknown> {
	const session = ctx.sessionManager;
	const sessionId = session.getSessionId();
	const unavailable = (reason: string) => ({ status: "unavailable", reason });
	if (signal.aborted) return Promise.resolve(unavailable("cancelled"));
	return new Promise((resolve) => {
		const controller = new AbortController();
		let open = true;
		let offered = false;
		let done = false;
		const finish = (result: unknown) => {
			if (done) return;
			done = true;
			open = false;
			clearTimeout(timer);
			signal.removeEventListener("abort", cancel);
			resolve(result);
			controller.abort();
		};
		const cancel = () => finish(unavailable("cancelled"));
		const timer = setTimeout(() => finish(unavailable("timeout")), deadlineMs);
		signal.addEventListener("abort", cancel, { once: true });
		try {
			pi.events.emit("usage:query:v1", {
				session,
				sessionId,
				providerId,
				refresh: true,
				signal: controller.signal,
				respond(result: unknown) {
					const accepted = open && !offered && !done;
					if (accepted) offered = true;
					void Promise.resolve(result).then(
						(value) => {
							if (accepted) finish(value);
						},
						() => {
							if (accepted) finish(unavailable("protocol-error"));
						},
					);
					return accepted;
				},
			});
		} catch {
			finish(unavailable("protocol-error"));
		} finally {
			open = false;
		}
		if (!offered) finish(unavailable("no-service"));
	});
}

async function save(directory: string, snapshot: Snapshot): Promise<void> {
	await mkdir(directory, { recursive: true, mode: 0o700 });
	const target = join(directory, `${snapshot.providerId}.json`);
	const partial = `${target}.${process.pid}.partial`;
	await writeFile(partial, snapshot.body, { mode: 0o600 });
	await rename(partial, target);
}

export function createUsageSnapshot(pi: Api, options: SnapshotOptions = {}): { idle(): Promise<void> } {
	const now = options.now ?? Date.now;
	const intervalMs = options.intervalMs ?? 5 * 60_000;
	const retryMs = options.retryMs ?? 60_000;
	const deadlineMs = options.deadlineMs ?? 15_000;
	const nextAt = new Map<string, number>();
	let running: Promise<void> = Promise.resolve();
	let controller: AbortController | undefined;
	let busy = false;

	const refresh = async (ctx: Context, providerId: string) => {
		const started = now();
		nextAt.set(providerId, started + retryMs);
		controller = new AbortController();
		try {
			const snapshot = snapshotOf(await query(pi, ctx, { providerId, signal: controller.signal, deadlineMs }), now());
			if (!snapshot) return;
			await save(options.directory ?? snapshotDirectory(), snapshot);
			nextAt.set(providerId, started + intervalMs);
		} catch {
			nextAt.set(providerId, started + retryMs);
		} finally {
			controller = undefined;
			busy = false;
		}
	};

	const onTurn = (_event: unknown, ctx: Context) => {
		const providerId = ctx.model?.provider;
		if (busy || typeof providerId !== "string" || !PROVIDER.test(providerId)) return;
		if (now() < (nextAt.get(providerId) ?? -Infinity)) return;
		busy = true;
		running = refresh(ctx, providerId);
	};
	pi.on("turn_end", onTurn);
	pi.on("agent_end", onTurn);
	pi.on("session_shutdown", () => {
		controller?.abort();
	});
	return { idle: () => running };
}

export default function pigUsageSnapshot(pi: Api): void {
	createUsageSnapshot(pi);
}
