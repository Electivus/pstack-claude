import type { QueryFailure } from "./types.ts";

// Port-owned modules import the query error from here rather than from
// github.ts, which imports them; github.ts re-exports it for its callers.
// The line gh prints when a Claude Code cloud session's GitHub proxy refuses GraphQL.
export const GRAPHQL_REFUSAL =
  "GitHub GraphQL is not available from Claude Code sessions";

// GitHub's GraphQL answer for a repository or pull request it does not have,
// which is also its answer for a repository the token cannot read. `gh api
// graphql` prints it after "gh: ", and gh's own commands print it after
// "GraphQL: " with the field path in parentheses. Newer gh prints a hint block
// first, so every line is checked.
const UNRESOLVED =
  /^(?:gh|GraphQL): (Could not resolve to a (?:Repository|PullRequest) .*?)(?: \([\w.]+\))?$/;
export function unresolvedMessage(stderr: string): string | undefined {
  for (const line of stderr.split(/\r?\n/)) {
    const match = UNRESOLVED.exec(line.trim());
    if (match) return match[1].slice(0, 240);
  }
  return undefined;
}

export class WatcherQueryError extends Error {
  readonly failure: QueryFailure;
  constructor(failure: QueryFailure) {
    super(failure.detail);
    this.name = "WatcherQueryError";
    this.failure = failure;
  }
}

function raw(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export function missing(path: string, value?: unknown): never {
  throw new WatcherQueryError({
    kind: "missing-field",
    retryable: true,
    detail:
      value === undefined
        ? `missing ${path}`
        : `invalid ${path}: ${raw(value)}`,
    ...(value === undefined ? {} : { rawValue: raw(value) }),
  });
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
