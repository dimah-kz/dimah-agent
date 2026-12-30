import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Exercise the real CLI without changing the checkout or publishing anything.
const cwd = mkdtempSync(join(tmpdir(), "dimah-agent-release-"));
const manifest = join(cwd, "package.json");
const entries = join(cwd, ".tegami");
const name = "@dimah-agent/usage";

function expectBlocked(...args: string[]) {
  const result = spawnSync(
    process.execPath,
    [join(import.meta.dirname, "tegami.mts"), ...args],
    {
      cwd,
      encoding: "utf8",
      // The fixture has no Git checkout or GitHub credentials.
      env: { ...process.env, CI: "", GITHUB_TOKEN: "", RELEASE_BRANCH: "main" },
    },
  );
  const output = result.stdout + result.stderr;
  assert.equal(result.status, 1, output);
  assert.match(output, /Blocked @dimah-agent\/usage@1\.0\.0/, output);
}

try {
  mkdirSync(entries);
  const original = JSON.stringify({ name, version: "0.3.0" });
  writeFileSync(manifest, original);
  writeFileSync(
    join(entries, "breaking.md"),
    `---\npackages:\n  "${name}": major\n---\n\n### Breaking change\n`,
  );
  expectBlocked("version", "--no-checks");
  assert.equal(readFileSync(manifest, "utf8"), original);

  copyFileSync(".tegami/publish-lock.yaml", join(entries, "publish-lock.yaml"));
  writeFileSync(manifest, JSON.stringify({ name, version: "1.0.0" }));
  expectBlocked("publish", "--dry-run");
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
