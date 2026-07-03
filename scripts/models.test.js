"use strict";
const { test } = require("node:test");
const assert = require("node:assert");
const { resolveModel, tierModel, loadConfig } = require("./lib/models.js");

test("tier names resolve to the configured ids", () => {
  assert.strictEqual(resolveModel("cheap"), "claude-haiku-4-5-20251001");
  assert.strictEqual(resolveModel("standard"), "claude-sonnet-4-6");
  assert.strictEqual(resolveModel("capable"), "claude-opus-4-8");
  assert.strictEqual(resolveModel("frontier"), "claude-fable-5");
});

test("assignment roles resolve through their tier", () => {
  assert.strictEqual(resolveModel("worker"), "claude-haiku-4-5-20251001");        // cheap
  assert.strictEqual(resolveModel("schema_validator"), "claude-haiku-4-5-20251001");
  assert.strictEqual(resolveModel("integration_validator"), "claude-sonnet-4-6"); // standard
  assert.strictEqual(resolveModel("csuite_council"), "claude-fable-5");           // frontier
  assert.strictEqual(resolveModel("acceptance_judge"), "claude-fable-5");         // frontier
  assert.strictEqual(resolveModel("escalation"), "claude-opus-4-8");              // capable
});

test("literal model ids pass through unchanged (back-compat)", () => {
  assert.strictEqual(resolveModel("claude-sonnet-4-6"), "claude-sonnet-4-6");
  assert.strictEqual(resolveModel("claude-opus-4-6"), "claude-opus-4-6");
  assert.strictEqual(resolveModel("claude-haiku-4-5-20251001"), "claude-haiku-4-5-20251001");
  assert.strictEqual(resolveModel("claude-fable-5"), "claude-fable-5");
});

test("empty / unknown tokens fall back to the given tier", () => {
  assert.strictEqual(resolveModel("", "cheap"), "claude-haiku-4-5-20251001");
  assert.strictEqual(resolveModel(undefined, "capable"), "claude-opus-4-8");
  assert.strictEqual(resolveModel("nonsense-token"), "claude-sonnet-4-6"); // default fallback = standard
  assert.strictEqual(resolveModel("nonsense-token", "frontier"), "claude-fable-5");
});

test("config loads tiers and assignments from models.yaml", () => {
  const cfg = loadConfig();
  assert.ok(cfg.tiers.cheap && cfg.tiers.frontier);
  assert.strictEqual(cfg.assignments.worker, "cheap");
  assert.strictEqual(cfg.assignments.acceptance_judge, "frontier");
});

test("tierModel resolves a bare tier and defaults unknown to standard", () => {
  assert.strictEqual(tierModel("capable"), "claude-opus-4-8");
  assert.strictEqual(tierModel("bogus"), "claude-sonnet-4-6");
});
