import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const root = join(__dirname, "..");

test("package and source contain no remote server or proxy surface", () => {
  const packageJson = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const forbiddenDependencies = [
    "express",
    "graphql-request",
    "http-proxy-agent",
    "https-proxy-agent",
    "uuid",
  ];
  for (const dependency of forbiddenDependencies) {
    assert.equal(packageJson.dependencies?.[dependency], undefined);
  }

  const sourceDir = join(root, "src");
  assert.equal(readdirSync(sourceDir).includes("server.ts"), false);
  assert.equal(readdirSync(sourceDir).includes("auth.ts"), false);
  const source = ["stdio.ts", "streeteasy/index.ts"]
    .map((path) => readFileSync(join(sourceDir, path), "utf8"))
    .join("\n");
  for (const forbidden of [
    "STREETEASY_PROXY",
    "HTTPS_PROXY",
    "ALL_PROXY",
    "MCP_DISABLE_AUTH",
    "createServer(",
    ".listen(",
  ]) {
    assert.equal(source.includes(forbidden), false, `found forbidden surface: ${forbidden}`);
  }
});
