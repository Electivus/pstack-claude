#!/usr/bin/env node
// Append a well-formed row to a show-me-your-work decision log (TSV).
// Usage: node log.mjs <logfile> <phase> <decision> <why> <evidence> <result>
import { execFileSync } from "node:child_process";
import { appendFileSync, closeSync, fstatSync, mkdirSync, openSync, writeSync } from "node:fs";
import { basename, dirname } from "node:path";

const USAGE = "usage: log.mjs <logfile> <phase> <decision> <why> <evidence> <result>";
const HEADER = "ts\tphase\tdecision\twhy\tevidence\tresult\n";

// Strip tabs, LF, and CR so a cell stays on one line, and prefix any cell a
// spreadsheet would parse as a formula (= + - @) or a TSV reader as an opening
// field quote (") with a single quote. The skill expects this log to be read in
// spreadsheets, so attacker-controlled evidence (PR titles, filenames,
// generated text) must not become formula execution when a reviewer opens it.
function clean(cell) {
  const flat = cell.replace(/[\t\n\r]/g, " ");
  return /^[=+\-@"]/.test(flat) ? `'${flat}` : flat;
}

// Keep a log inside a git worktree out of `git status` without editing the
// repository's .gitignore. A log that is already tracked or ignored is left
// alone. A failure only warns: a read-only .git or an older git must not cost
// the row.
function excludeFromGit(logfile) {
  const name = basename(logfile);
  const git = (...args) => execFileSync("git", ["-C", dirname(logfile), ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  const ok = (...args) => {
    try {
      git(...args);
      return true;
    } catch {
      return false;
    }
  };
  if (!ok("rev-parse", "--is-inside-work-tree") || ok("ls-files", "--error-unmatch", "--", name) || ok("check-ignore", "-q", "--", name)) return;
  try {
    const exclude = git("rev-parse", "--path-format=absolute", "--git-path", "info/exclude").replace(/\n$/, "");
    const prefix = git("rev-parse", "--show-prefix").replace(/\n$/, "");
    mkdirSync(dirname(exclude), { recursive: true });
    appendFileSync(exclude, `/${prefix}${name}\n`);
  } catch {
    process.stderr.write(`log.mjs: could not add ${logfile} to info/exclude, so git status lists it\n`);
  }
}

function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

const args = process.argv.slice(2);
if (args.length !== 6) fail(USAGE);
const [logfile, ...cells] = args;

const ts = new Date().toISOString().replace(/\.\d+Z$/, "Z");
const row = Buffer.from(`${[ts, ...cells.map(clean)].join("\t")}\n`, "utf8");

try {
  mkdirSync(dirname(logfile), { recursive: true });
  // Append only, never truncate. Creating the file exclusively lets exactly
  // one of several first writers add the header. An existing empty file also
  // gets one, and a network mount that misreports the size of a log that
  // exists costs one stray header line, not the rows.
  let fd;
  let fresh = false;
  try {
    fd = openSync(logfile, "ax");
    fresh = true;
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    fd = openSync(logfile, "a");
  }
  const prefix = fresh || fstatSync(fd).size === 0 ? Buffer.from(HEADER) : Buffer.alloc(0);
  // One write call, header included, so parallel writers cannot interleave a
  // row longer than a stdio buffer or land a row ahead of the header. Node
  // ignores SIGXFSZ, so a file-size limit surfaces here as a short write or
  // EFBIG.
  const written = writeSync(fd, Buffer.concat([prefix, row]));
  closeSync(fd);
  const appended = Math.max(0, written - prefix.length);
  if (appended !== row.length) {
    fail(`log.mjs: short write, appended ${appended} of ${row.length} bytes of the row`);
  }
} catch (error) {
  fail(`log.mjs: ${error.message}`);
}
excludeFromGit(logfile);
