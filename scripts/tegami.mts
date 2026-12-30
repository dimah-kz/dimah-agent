import { execFileSync, execSync } from "node:child_process";
import { tegami, type TegamiPlugin } from "tegami";
import { runCli } from "tegami/cli";
import { github } from "tegami/plugins/github";

/**
 * Release lines by branch. `main` publishes the `@dimah-agent/*` group on `latest`.
 * A prerelease line adds its branch here with a `prerelease` identifier and
 * a dist-tag other than `latest`. See docs/agents/release.md.
 */
interface ReleaseLine {
  /** npm dist-tag. Only `main` may claim `latest`. */
  distTag: string;
  /** Prerelease identifier. Omitted on stable lines. */
  prerelease?: string;
}

const lines: Record<string, ReleaseLine> = {
  main: { distTag: "latest" },
};

const repo = "dimah-kz/dimah-agent";

function releaseBranch(): string {
  // Publish runs via workflow_run, whose GITHUB_REF stays on the default
  // branch. The workflow sets RELEASE_BRANCH from the branch that CI built.
  const configured = process.env.RELEASE_BRANCH?.trim();
  if (configured) return configured;
  const base = process.env.GITHUB_BASE_REF?.trim();
  if (base) return base;
  const refName = process.env.GITHUB_REF_NAME?.trim();
  if (refName && refName !== "HEAD") return refName;

  return execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
    encoding: "utf8",
  }).trim();
}

const command = process.argv[2] ?? "";
const branch = releaseBranch();
const line = Object.hasOwn(lines, branch) ? lines[branch] : undefined;

if (
  !line &&
  (command === "ci" || command === "version" || command === "publish")
) {
  throw new Error(
    `"${branch}" is not a release line. Add it to \`lines\` in scripts/tegami.mts.`,
  );
}

const active: ReleaseLine = line ?? { distTag: "latest" };

function requireZeroMajor(name: string, version: string | undefined) {
  if (!version?.startsWith("0.")) {
    throw new Error(
      `Blocked ${name}@${version}. Releases must stay on 0.x. Use a minor bump for breaking changes. See docs/agents/release.md.`,
    );
  }
}

// Keep this guard until the maintainer explicitly approves a stable API.
const zeroMajorOnly: TegamiPlugin = {
  name: "zero-major-only",
  initCliDraft(draft) {
    for (const pkg of this.graph.getPackages()) {
      const next = draft.getPackageDraft(pkg.id)?.bumpVersion(pkg);
      requireZeroMajor(pkg.name, next ?? pkg.version);
    }
  },
  // A publish from an existing lock can skip versioning entirely.
  initPublishPlan() {
    for (const pkg of this.graph.getPackages()) {
      requireZeroMajor(pkg.name, pkg.version);
    }
  },
};

/** Build the package via Turbo immediately before npm publish. */
function buildOnPublish(): TegamiPlugin {
  return {
    name: "build-on-publish",
    async willPublish({ pkg }) {
      // One command string: `pnpm` is a `.cmd` shim on Windows and needs
      // the shell. `pkg.name` is a workspace package name.
      execSync(`pnpm exec turbo run build --filter ${pkg.name}`, {
        cwd: this.cwd,
        stdio: "inherit",
      });
    },
  };
}

const paper = tegami({
  groups: {
    "dimah-agent": {
      syncBump: true,
      syncGitTag: true,
      prerelease: active.prerelease,
      npm: { distTag: active.distTag },
    },
  },
  // syncBump also versions private packages. Only these three npm ids ship.
  packages: () => ({ group: "dimah-agent" }),
  ignore: [/^npm:(?!@dimah-agent\/(?:server|usage|rate-limit)$)/],
  npm: {
    client: "pnpm",
    updateLockFile: true,
    bumpDep: () => false,
    trustedPublish: {
      provider: "github",
      workflow: "publish.yml",
    },
  },
  plugins: [
    zeroMajorOnly,
    buildOnPublish(),
    github({
      repo,
      versionPr: {
        base: branch,
        // A slash would collide with publish-group refs (`tegami/version-packages`).
        branch: `tegami-version-packages-${branch}`,
      },
    }),
  ],
});

await runCli(paper);
