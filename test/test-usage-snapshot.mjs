/** Offline checks for the usage snapshot writer, driven by a fake usage:query:v1 service. */
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import extension, { createUsageSnapshot, snapshotDirectory } from "../extensions/pig-usage-snapshot.ts";

function harness(t, answer, options = {}) {
	const directory = mkdtempSync(join(tmpdir(), "pig-usage-snapshot-"));
	t.after(() => rmSync(directory, { recursive: true, force: true }));
	const handlers = new Map();
	const requests = [];
	let clock = 1_000_000;
	const pi = {
		on: (name, handler) => handlers.set(name, handler),
		events: {
			emit(channel, request) {
				assert.equal(channel, "usage:query:v1");
				requests.push(request);
				if (answer !== undefined) request.respond(answer(request));
			},
		},
	};
	const snapshot = createUsageSnapshot(pi, { directory, now: () => clock, intervalMs: 300_000, retryMs: 60_000, deadlineMs: 1_000, ...options });
	const session = { getSessionId: () => "session-1" };
	const turn = async (provider = "openai-codex", event = "turn_end") => {
		handlers.get(event)({}, { sessionManager: session, model: { provider } });
		await snapshot.idle();
	};
	return { directory, handlers, requests, turn, advance: (ms) => (clock += ms), file: (provider = "openai-codex") => join(directory, `${provider}.json`) };
}

const report = {
	status: "ready",
	providerId: "openai-codex",
	source: "refresh",
	expiresAt: 2_000_000,
	report: {
		providerId: "openai-codex",
		providerName: "OpenAI Codex",
		capturedAt: 999_000,
		source: "codex",
		semantics: { kind: "consumer-subscription", label: "plan" },
		accountLabel: "someone@example.com",
		buckets: [
			{ id: "weekly", label: "Weekly window", unit: "percent", used: 91.5, windowMinutes: 10080, resetsAt: 1_700_000_000_000, modelKeys: ["x"] },
			{ id: "bad", label: "Bad", unit: "usd", used: Number.NaN, limit: "100" },
		],
		metrics: [{ id: "plan", label: "Plan", value: "plus" }],
		notes: ["note"],
	},
};

test("a refreshed report is written without account details, owner-only", async (t) => {
	const h = harness(t, () => Promise.resolve(report));
	await h.turn();
	assert.equal(h.requests.length, 1);
	const request = h.requests[0];
	assert.equal(request.providerId, "openai-codex");
	assert.equal(request.refresh, true);
	assert.equal(request.sessionId, "session-1");
	const written = JSON.parse(readFileSync(h.file(), "utf8"));
	assert.deepEqual(written, {
		schema: "pig.usage-snapshot/1",
		providerId: "openai-codex",
		capturedAt: 999_000,
		buckets: [
			{ id: "weekly", label: "Weekly window", unit: "percent", used: 91.5, windowMinutes: 10080, resetsAt: 1_700_000_000_000 },
			{ id: "bad", label: "Bad", unit: "usd" },
		],
	});
	assert.equal(statSync(h.file()).mode & 0o777, 0o600);
	assert.equal(statSync(h.directory).mode & 0o077, 0);
});

test("reads at most once per provider each interval, and agent_end counts as a turn", async (t) => {
	const h = harness(t, () => report);
	await h.turn();
	await h.turn("openai-codex", "agent_end");
	assert.equal(h.requests.length, 1);
	h.advance(299_999);
	await h.turn();
	assert.equal(h.requests.length, 1);
	h.advance(1);
	await h.turn("openai-codex", "agent_end");
	assert.equal(h.requests.length, 2);
	await h.turn("opencode-go");
	assert.equal(h.requests.length, 3);
});

test("an unavailable read writes nothing and retries after the shorter wait", async (t) => {
	const h = harness(t, () => ({ status: "unavailable", providerId: "openai-codex", reason: "not-ready" }));
	await h.turn();
	assert.equal(existsSync(h.file()), false);
	h.advance(59_999);
	await h.turn();
	assert.equal(h.requests.length, 1);
	h.advance(1);
	await h.turn();
	assert.equal(h.requests.length, 2);
});

test("a report for another provider, a bad provider id, and no service write nothing", async (t) => {
	const other = harness(t, () => ({ ...report, providerId: "anthropic" }));
	await other.turn();
	assert.equal(existsSync(other.file()), false);
	const bad = harness(t, () => report);
	await bad.turn("../escape");
	bad.handlers.get("turn_end")({}, { sessionManager: { getSessionId: () => "s" } });
	assert.equal(bad.requests.length, 0);
	const none = harness(t, undefined);
	await none.turn();
	assert.equal(none.requests.length, 1);
	assert.equal(existsSync(none.file()), false);
});

test("a hung read times out, and shutdown cancels a read in flight", async (t) => {
	const hung = harness(t, () => new Promise(() => {}), { deadlineMs: 20 });
	await hung.turn();
	assert.equal(hung.requests[0].signal.aborted, true);
	assert.equal(existsSync(hung.file()), false);
	const h = harness(t, () => new Promise(() => {}), { deadlineMs: 60_000 });
	h.handlers.get("turn_end")({}, { sessionManager: { getSessionId: () => "s" }, model: { provider: "openai-codex" } });
	h.handlers.get("session_shutdown")({}, {});
	await new Promise((resolve) => setImmediate(resolve));
	assert.equal(h.requests[0].signal.aborted, true);
});

test("the snapshot directory follows PiG's agent directory unless set outright", () => {
	assert.equal(snapshotDirectory({ PIG_USAGE_SNAPSHOT_DIR: "/a" }), "/a");
	assert.equal(snapshotDirectory({ PIG_CODING_AGENT_DIR: "/agent" }), join("/agent", "usage"));
	assert.equal(snapshotDirectory({ PIG_HOME: "/pig" }), join("/pig", "agent", "usage"));
	assert.equal(typeof extension, "function");
});
