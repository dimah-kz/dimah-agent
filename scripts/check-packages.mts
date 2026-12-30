import assert from "node:assert/strict";
import { execFileSync, execSync } from "node:child_process";
import {
  copyFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { format, resolveConfig } from "prettier";

interface PackedLibrary {
  name: string;
  version: string;
  filename: string;
  files: { path: string }[];
  manifest: {
    exports: Record<string, string | { types: string; default: string }>;
    dependencies: Record<string, string>;
    peerDependencies: Record<string, string>;
    repository: { directory: string; url: string };
    publishConfig?: { access?: string };
    private?: boolean;
  };
}

const consumer = mkdtempSync(resolve(tmpdir(), "dimah-agent-consumer-"));
try {
  // Keep the temp path out of shell syntax, including when it contains spaces.
  const destination =
    process.platform === "win32" ? '"%PACK_DIR%"' : '"$PACK_DIR"';
  const packages = JSON.parse(
    execSync(
      `pnpm --filter @dimah-agent/server --filter @dimah-agent/usage --filter @dimah-agent/rate-limit pack --json --pack-destination ${destination}`,
      { encoding: "utf8", env: { ...process.env, PACK_DIR: consumer } },
    ),
  ) as PackedLibrary[];
  await checkPackages(packages);
  checkConsumer(packages);
} finally {
  rmSync(consumer, { recursive: true, force: true, maxRetries: 3 });
}

async function checkPackages(packages: PackedLibrary[]) {
  const server = packages.find((pkg) => pkg.name === "@dimah-agent/server");
  const usage = packages.find((pkg) => pkg.name === "@dimah-agent/usage");
  const rateLimit = packages.find(
    (pkg) => pkg.name === "@dimah-agent/rate-limit",
  );
  assert(server && usage && rateLimit, "All three libraries must be packed.");
  assert.equal(rateLimit.version, server.version);
  assert.equal(
    rateLimit.manifest.peerDependencies[server.name],
    server.version,
  );
  assert.equal(packages.length, 3);
  assert.equal(usage.version, server.version);
  assert.equal(usage.manifest.peerDependencies[server.name], server.version);

  for (const { name, files, manifest } of packages) {
    assert(!manifest.private, `${name} is private`);
    assert.equal(manifest.publishConfig?.access, "public");
    assert.equal(
      manifest.repository.url.replace(/^git\+/, ""),
      "https://github.com/dimah-kz/dimah-agent.git",
    );
    assert.equal(
      manifest.repository.directory,
      `packages/${name.split("/")[1]}`,
    );
    const paths = new Set(files.map((file) => file.path));
    for (const path of paths) {
      assert(
        /^(?:README\.md|LICENSE|CHANGELOG\.md|package\.json|dist\/[\w./-]+\.(?:js|js\.map|d\.ts|d\.ts\.map))$/.test(
          path,
        ),
        `${name} contains an unexpected file: ${path}`,
      );
    }
    for (const file of ["README.md", "LICENSE", "package.json"]) {
      assert(paths.has(file), `${name} is missing ${file}`);
    }
    for (const deps of [manifest.dependencies, manifest.peerDependencies]) {
      for (const [dep, version] of Object.entries(deps)) {
        assert(
          !/^(?:catalog|workspace|link|file):/.test(version),
          `${name} has a local dependency on ${dep}`,
        );
      }
    }
    assert(manifest.exports["."], `${name} has no main entry point`);
    for (const entry of Object.values(manifest.exports)) {
      if (typeof entry === "string") {
        assert(paths.has(entry.slice(2)), `${name} is missing ${entry}`);
        continue;
      }
      for (const file of [entry.types, entry.default]) {
        assert(paths.has(file.slice(2)), `${name} is missing ${file}`);
      }
      await import(
        pathToFileURL(resolve(manifest.repository.directory, entry.default))
          .href
      );
    }
    console.log(`Checked ${name} (${paths.size} files)`);
  }
}

function installedVersion(path: string) {
  return (
    JSON.parse(readFileSync(resolve(path, "package.json"), "utf8")) as {
      version: string;
    }
  ).version;
}

function checkConsumer(packages: PackedLibrary[]) {
  const dependencies = Object.fromEntries(
    packages.map(({ name, filename }) => [
      name,
      `file:./${basename(filename)}`,
    ]),
  );
  const manifest = {
    name: "dimah-agent-consumer",
    private: true,
    type: "module",
    dependencies: {
      ...dependencies,
      ai: installedVersion("packages/server/node_modules/ai"),
    },
    devDependencies: {
      "@types/node": installedVersion("node_modules/@types/node"),
      typescript: installedVersion("node_modules/typescript"),
    },
  };
  writeFileSync(resolve(consumer, "package.json"), JSON.stringify(manifest));
  copyFileSync("tests/consumer/index.ts", resolve(consumer, "index.ts"));
  const options = { cwd: consumer, stdio: "inherit" } as const;
  execSync(
    "pnpm install --ignore-scripts --no-frozen-lockfile --prefer-offline",
    options,
  );
  execSync(
    "pnpm exec tsc --strict --noEmit --module nodenext --target esnext --types node index.ts",
    options,
  );
  execFileSync(process.execPath, ["index.ts"], options);
  console.log("Checked consumer types and runtime with all installed tarballs");
}

// Exercise the built CLI and catch stale relations before shipping the example.
const example = resolve("examples/with-nextjs");
const filepath = resolve(example, "db/usage.ts");
const generated = resolve(tmpdir(), `dimah-agent-${crypto.randomUUID()}.ts`);
try {
  execFileSync(
    process.execPath,
    [
      "--import",
      "tsx",
      "scripts/usage.mts",
      "generate",
      "latest",
      "-o",
      generated,
    ],
    { cwd: example },
  );
  const options = { ...(await resolveConfig(filepath)), filepath };
  assert.equal(
    await format(readFileSync(filepath, "utf8"), options),
    await format(readFileSync(generated, "utf8"), options),
    "The Drizzle schema is stale. Run pnpm --filter @dimah-agent/example-with-nextjs db:generate.",
  );
  console.log("Checked the generated Drizzle schema");
} finally {
  rmSync(generated, { force: true });
}
