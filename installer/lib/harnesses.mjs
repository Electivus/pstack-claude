import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";

const REPO = "Electivus/pstack-claude";
const SKILLS_LABEL =
  "~/.agents/skills (Gemini CLI, Prime Agent, DeepSeek Harness, skills-only Codex)";

const run = (...argv) => ({ kind: "run", argv });

export const VIBE_LAYOUT = {
  add: [
    { from: "vibe/plugin.json", to: "plugin.json" },
    { from: "vibe/ai.mistral.vibe", to: "ai.mistral.vibe" },
  ],
};

export const AGY_LAYOUT = {
  exclude: ["agents"],
};

// The home of the profile a bare `hermes` command runs in, so the copy lands
// where `hermes plugins enable` looks. HERMES_HOME may name a profile's own
// directory. Otherwise the profile saved by `hermes profile use` applies, even
// when HERMES_HOME names the root. A saved profile that was deleted is not
// created again: Hermes then refuses the enable step and says how to switch.
export function resolveHermesHome({ home, env, platform }) {
  const value = (env.HERMES_HOME ?? "").trim();
  const native = platform === "win32" ? join(env.LOCALAPPDATA || join(home, "AppData", "Local"), "hermes") : join(home, ".hermes");
  const root = value ? resolve(value.replace(/^~(?=$|[\\/])/, () => home)) : native;
  if (basename(dirname(root)) === "profiles") return root;
  let profile = "";
  try {
    profile = readFileSync(join(root, "active_profile"), "utf8").replace(/^\uFEFF/, "").trim();
  } catch {
    // No saved profile.
  }
  const saved = join(root, "profiles", profile);
  return profile && profile !== "default" && existsSync(saved) ? saved : root;
}

// Vibe loads user plugins from $VIBE_HOME/plugins when VIBE_HOME is set. It
// expands a leading ~ to the home directory, and so does this. Any other
// relative value is ignored, with a warning, since Vibe resolves it against
// its own working directory and this one may differ.
export function resolveVibeHome(value = "", home, pathSep = sep) {
  const tilde = value === "~" || value.startsWith("~/") || (pathSep === "\\" && value.startsWith("~\\"));
  const expanded = tilde ? join(home, value.slice(1)) : value;
  const ignored = expanded !== "" && !isAbsolute(expanded);
  const root = isAbsolute(expanded) ? expanded : join(home, ".vibe");
  return { root, to: join(root, "plugins", "pstack"), ignored };
}

// One row per harness. `steps` is a list of tagged steps: run (spawn the
// CLI), copy (a tree), stage (a fresh copy without the top-level entries in
// exclude), link-skills (one symlink per skill), sync-skills (one editable
// copy per skill) or manual (in-session instructions, nothing to run).
// Profiles that transform the staged plugin tree declare `layout` here so
// build validators and the generator read the same overlay or exclusion
// data.
export const HARNESSES = [
  {
    id: "claude",
    name: "Claude Code",
    bin: "claude",
    needsBundle: false,
    steps: () => [
      run("claude", "plugin", "marketplace", "add", REPO),
      run("claude", "plugin", "install", "pstack@pstack-claude"),
    ],
  },
  {
    id: "codex",
    name: "Codex",
    bin: "codex",
    needsBundle: false,
    steps: () => [
      run("codex", "plugin", "marketplace", "add", REPO),
      run("codex", "plugin", "add", "pstack@pstack-claude"),
    ],
  },
  {
    id: "pi",
    name: "Pi",
    bin: "pi",
    needsBundle: false,
    steps: () => [run("pi", "install", `git:github.com/${REPO}`)],
  },
  {
    id: "copilot",
    name: "GitHub Copilot",
    bin: "copilot",
    needsBundle: false,
    steps: () => [
      run("copilot", "plugin", "marketplace", "add", REPO),
      run("copilot", "plugin", "install", "pstack@pstack-claude"),
    ],
  },
  {
    id: "muse",
    name: "Muse",
    bin: "muse",
    needsBundle: true,
    steps: ({ pluginDir }) => [
      run("muse", "plugins", "install", pluginDir),
      run("muse", "plugins", "approve", "pstack"),
    ],
  },
  {
    id: "omp",
    name: "OMP",
    bin: "omp",
    needsBundle: false,
    steps: () => [
      run("omp", "plugin", "marketplace", "add", REPO),
      run("omp", "plugin", "install", "--scope", "user", "pstack@pstack-claude"),
    ],
  },
  {
    id: "kimi",
    name: "Kimi Code CLI",
    bin: "kimi",
    needsBundle: false,
    steps: () => [
      {
        kind: "manual",
        lines: [
          "Close other Kimi sessions, start a fresh Kimi Code CLI session, then run:",
          `/plugins install https://github.com/${REPO}`,
          "/reload",
        ],
      },
    ],
  },
  {
    id: "grok",
    name: "Grok Build",
    bin: "grok",
    needsBundle: true,
    steps: ({ pluginDir }) => [
      run("grok", "plugin", "install", pluginDir, "--trust"),
      run("grok", "plugin", "enable", "pstack"),
    ],
  },
  {
    id: "minimax",
    name: "MiniMax Code",
    bin: "mcode",
    needsBundle: true,
    steps: ({ home, env, pluginDir }) => [
      {
        kind: "copy",
        from: pluginDir,
        to: join(env.MINIMAX_DATA_DIR || join(home, ".minimax"), "plugins", "pstack"),
      },
    ],
  },
  {
    id: "opencode",
    name: "OpenCode 2",
    bin: "opencode",
    needsBundle: false,
    steps: () => [run("opencode", "plugin", "add", `github:${REPO}#main`)],
  },
  {
    id: "vibe",
    name: "Vibe",
    bin: "vibe",
    needsBundle: true,
    layout: VIBE_LAYOUT,
    // Vibe's native plugin format needs its manifest at the plugin root, so the
    // build under vibe/ is copied there after the shared tree.
    steps: ({ home, env, pluginDir }) => {
      const value = env.VIBE_HOME ?? "";
      const { to, ignored } = resolveVibeHome(value, home);
      return [
        {
          kind: "stage",
          from: pluginDir,
          to,
          add: VIBE_LAYOUT.add,
          ...(ignored && {
            warning: `VIBE_HOME "${value}" is not an absolute path, so pstack goes to ${to} instead. Vibe resolves a relative VIBE_HOME against the folder it starts in. Set VIBE_HOME to an absolute path and run again.`,
          }),
        },
      ];
    },
  },
  {
    id: "agy",
    name: "Antigravity (agy)",
    bin: "agy",
    needsBundle: true,
    layout: AGY_LAYOUT,
    steps: ({ pluginDir }) => {
      const agyDir = `${pluginDir}-agy`;
      return [
        { kind: "stage", from: pluginDir, to: agyDir, exclude: AGY_LAYOUT.exclude },
        run("agy", "plugin", "install", agyDir),
      ];
    },
  },
  {
    id: "freehand",
    name: "Freehand",
    bin: "freehand",
    needsBundle: true,
    steps: ({ home, env, pluginDir }) => [
      {
        kind: "link-skills",
        from: join(pluginDir, "skills"),
        to: resolve(env.FREEHAND_HOME || join(home, ".freehand"), "skills"),
      },
    ],
  },
  {
    id: "hermes",
    name: "Hermes Agent",
    bin: "hermes",
    needsBundle: true,
    // Skills are copies in Hermes's own skills folder, where its background
    // review can improve them. Links would send its edits into the staged copy,
    // which the next run replaces. The plugin holds only the routing.
    steps: ({ home, env, platform, pluginDir }) => {
      const hermesHome = resolveHermesHome({ home, env, platform });
      return [
        { kind: "sync-skills", from: join(pluginDir, "skills"), to: join(hermesHome, "skills", "pstack") },
        { kind: "stage", from: join(pluginDir, "hermes"), to: join(hermesHome, "plugins", "pstack") },
        run("hermes", "plugins", "enable", "pstack"),
      ];
    },
  },
  {
    id: "pi-roam",
    name: "Pi Roam",
    bin: "pi-roam",
    needsBundle: true,
    // The plugin holds only the routing. Pi Roam finds skills in its own home
    // folder, so they are linked there. A second install of a known folder
    // changes nothing, so apply loads the new copy of the plugin.
    steps: ({ home, pluginDir }) => [
      { kind: "link-skills", from: join(pluginDir, "skills"), to: join(home, ".config", "pi", "skills") },
      run("pi-roam", "plugin", "install", pluginDir, "--yes"),
      run("pi-roam", "apply"),
    ],
  },
  {
    id: "openbot",
    name: "OpenBot",
    bin: null,
    needsBundle: false,
    // OpenBot installs a skill itself, from a folder inside the bot's own, and
    // keeps a hash of each file it wrote. So this writes nothing to a bot.
    steps: () => [
      {
        kind: "manual",
        lines: [
          "In a terminal, in a clone of this fork, write the package to a folder inside the bot's own:",
          'bun tools/openbot-package.mjs --out "<bot folder>/pstack-package"',
          "Then ask the bot in its chat: Create a local skill from the folder pstack-package.",
          "To update a bot that has it, ask: Revise the local skill pstack from the folder pstack-package.",
        ],
      },
    ],
  },
  {
    id: "skills",
    name: SKILLS_LABEL,
    bin: null,
    needsBundle: true,
    steps: ({ home, pluginDir }) => [
      {
        kind: "link-skills",
        from: join(pluginDir, "skills"),
        to: join(home, ".agents", "skills"),
      },
    ],
  },
];

export const harnessById = (id) => HARNESSES.find((harness) => harness.id === id);
