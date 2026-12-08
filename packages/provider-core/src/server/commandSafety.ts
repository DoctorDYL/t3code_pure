export type ShellCommandSafetyDecision =
  | { readonly risk: "safe" }
  | { readonly risk: "destructive"; readonly reason: string };

const SAFE_DECISION: ShellCommandSafetyDecision = { risk: "safe" };

const MAX_UNWRAP_DEPTH = 8;
const MAX_INPUT_DEPTH = 4;

interface ShellToken {
  readonly text: string;
  readonly quoted: boolean;
}

interface ShellSegment {
  readonly tokens: ReadonlyArray<ShellToken>;
  readonly pipedFromPrevious: boolean;
}

const POSIX_SHELLS = new Set(["sh", "bash", "zsh", "dash", "ash", "ksh", "mksh", "fish"]);

const COMMAND_PREFIXES = new Set([
  "command",
  "builtin",
  "exec",
  "nohup",
  "time",
  "nice",
  "ionice",
  "stdbuf",
]);

const PRIVILEGE_WRAPPERS = new Set(["sudo", "doas", "pkexec"]);

const SUDO_VALUE_FLAGS = new Set([
  "-u",
  "-g",
  "-h",
  "-p",
  "-C",
  "-D",
  "-T",
  "-U",
  "-R",
  "-r",
  "-t",
  "--user",
  "--group",
  "--host",
  "--prompt",
  "--close-from",
  "--chdir",
  "--command-timeout",
  "--other-user",
  "--chroot",
]);

const ENV_VALUE_FLAGS = new Set(["-u", "-C", "--unset", "--chdir"]);
const TIMEOUT_VALUE_FLAGS = new Set(["-s", "-k", "--signal", "--kill-after"]);
const XARGS_VALUE_FLAGS = new Set([
  "-a",
  "-d",
  "-E",
  "-e",
  "-I",
  "-i",
  "-L",
  "-l",
  "-n",
  "-P",
  "-s",
  "--arg-file",
  "--delimiter",
  "--eof",
  "--replace",
  "--max-lines",
  "--max-args",
  "--max-procs",
  "--max-chars",
]);

const GIT_GLOBAL_VALUE_FLAGS = new Set([
  "-C",
  "-c",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--super-prefix",
  "--exec-path",
  "--config-env",
]);

const GIT_PUSH_VALUE_FLAGS = new Set(["-o", "--push-option", "--repo", "--receive-pack", "--exec"]);

const REMOTE_FETCH_TOOLS = new Set(["curl", "wget"]);
const DISK_WIPE_TOOLS = new Set(["fdisk", "sfdisk", "cfdisk", "parted", "wipefs", "shred"]);
const SQL_CLI_TOOLS = new Set([
  "psql",
  "mysql",
  "mariadb",
  "sqlite3",
  "duckdb",
  "sqlcmd",
  "cockroach",
  "clickhouse-client",
  "usql",
  "pgcli",
  "mycli",
  "litecli",
  "prisma",
  "supabase",
  "turso",
  "wrangler",
  "bq",
]);

const DESTRUCTIVE_SQL_PATTERN = /\b(?:DROP\s+(?:DATABASE|TABLE)|TRUNCATE\s+TABLE)\b/i;

const BROAD_PERM_TARGET_PATHS = new Set([
  "/",
  "/*",
  "/bin",
  "/boot",
  "/dev",
  "/etc",
  "/lib",
  "/lib64",
  "/opt",
  "/root",
  "/sbin",
  "/sys",
  "/System",
  "/usr",
  "/var",
  "~",
  "$HOME",
  "${HOME}",
]);

const SAFE_DEV_OUTPUT_TARGETS = new Set(["/dev/null", "/dev/stdout", "/dev/stderr", "/dev/tty"]);

function destructive(reason: string): ShellCommandSafetyDecision {
  return { risk: "destructive", reason };
}

function isWhitespaceChar(ch: string): boolean {
  return ch === " " || ch === "\t" || ch === "\v" || ch === "\f";
}

function isEnvAssignmentToken(token: ShellToken): boolean {
  if (token.quoted) return false;
  const eqIndex = token.text.indexOf("=");
  if (eqIndex <= 0) return false;
  const name = token.text.slice(0, eqIndex);
  const first = name.charCodeAt(0);
  if (!((first >= 65 && first <= 90) || (first >= 97 && first <= 122) || first === 95)) {
    return false;
  }
  for (let i = 1; i < name.length; i += 1) {
    const code = name.charCodeAt(i);
    if (
      !(
        (code >= 65 && code <= 90) ||
        (code >= 97 && code <= 122) ||
        (code >= 48 && code <= 57) ||
        code === 95
      )
    ) {
      return false;
    }
  }
  return true;
}

function scanBalancedCommandSubstitution(source: string, openParenIndex: number): number {
  let depth = 1;
  let quote: "none" | "single" | "double" = "none";
  for (let i = openParenIndex + 1; i < source.length; i += 1) {
    const ch = source[i]!;
    if (quote === "single") {
      if (ch === "'") quote = "none";
      continue;
    }
    if (quote === "double") {
      if (ch === "\\") {
        i += 1;
      } else if (ch === '"') {
        quote = "none";
      }
      continue;
    }
    if (ch === "\\") {
      i += 1;
    } else if (ch === "'") {
      quote = "single";
    } else if (ch === '"') {
      quote = "double";
    } else if (ch === "(") {
      depth += 1;
    } else if (ch === ")") {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return source.length - 1;
}

function scanBacktickSubstitution(source: string, openTickIndex: number): number {
  for (let i = openTickIndex + 1; i < source.length; i += 1) {
    const ch = source[i]!;
    if (ch === "\\") {
      i += 1;
    } else if (ch === "`") {
      return i;
    }
  }
  return source.length - 1;
}

function scanShellSegments(source: string): {
  readonly segments: ReadonlyArray<ShellSegment>;
  readonly substitutions: ReadonlyArray<string>;
} {
  const segments: Array<ShellSegment> = [];
  const substitutions: Array<string> = [];
  let tokens: Array<ShellToken> = [];
  let quote: "none" | "single" | "double" = "none";
  let buf = "";
  let hasToken = false;
  let tokenQuoted = false;
  let pipedFromPrevious = false;

  const flushToken = (): void => {
    if (!hasToken) return;
    tokens.push({ text: buf, quoted: tokenQuoted });
    buf = "";
    hasToken = false;
    tokenQuoted = false;
  };

  const flushSegment = (nextIsPipe: boolean): void => {
    flushToken();
    if (tokens.length > 0) {
      segments.push({ tokens, pipedFromPrevious });
      tokens = [];
      pipedFromPrevious = nextIsPipe;
    } else if (!nextIsPipe) {
      pipedFromPrevious = false;
    }
  };

  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i]!;

    if (quote === "single") {
      if (ch === "'") {
        quote = "none";
      } else {
        buf += ch;
      }
      continue;
    }

    if (quote === "double") {
      if (ch === '"') {
        quote = "none";
      } else if (ch === "\\") {
        if (i + 1 < source.length) {
          const next = source[i + 1]!;
          if (next === "\n") {
            i += 1;
          } else if (next === '"' || next === "\\" || next === "$" || next === "`") {
            buf += next;
            i += 1;
          } else {
            buf += "\\" + next;
            i += 1;
          }
        } else {
          buf += "\\";
        }
      } else if (ch === "$" && source[i + 1] === "(") {
        const end = scanBalancedCommandSubstitution(source, i + 1);
        const inner = source.slice(i + 2, end);
        if (inner.trim().length > 0) substitutions.push(inner);
        buf += source.slice(i, end + 1);
        i = end;
      } else if (ch === "`") {
        const end = scanBacktickSubstitution(source, i);
        const inner = source.slice(i + 1, end);
        if (inner.trim().length > 0) substitutions.push(inner);
        buf += source.slice(i, end + 1);
        i = end;
      } else {
        buf += ch;
      }
      continue;
    }

    if (isWhitespaceChar(ch)) {
      flushToken();
    } else if (ch === "\n" || ch === "\r") {
      flushSegment(false);
    } else if (ch === "#" && !hasToken) {
      while (i + 1 < source.length && source[i + 1] !== "\n" && source[i + 1] !== "\r") {
        i += 1;
      }
    } else if (ch === "'") {
      quote = "single";
      hasToken = true;
      tokenQuoted = true;
    } else if (ch === '"') {
      quote = "double";
      hasToken = true;
      tokenQuoted = true;
    } else if (ch === "\\") {
      if (i + 1 < source.length) {
        const next = source[i + 1]!;
        if (next === "\n") {
          i += 1;
        } else if (next === "\r" && source[i + 2] === "\n") {
          i += 2;
        } else {
          buf += next;
          hasToken = true;
          i += 1;
        }
      } else {
        buf += "\\";
        hasToken = true;
      }
    } else if (ch === "$" && source[i + 1] === "(") {
      const end = scanBalancedCommandSubstitution(source, i + 1);
      const inner = source.slice(i + 2, end);
      if (inner.trim().length > 0) substitutions.push(inner);
      buf += source.slice(i, end + 1);
      hasToken = true;
      i = end;
    } else if (ch === "`") {
      const end = scanBacktickSubstitution(source, i);
      const inner = source.slice(i + 1, end);
      if (inner.trim().length > 0) substitutions.push(inner);
      buf += source.slice(i, end + 1);
      hasToken = true;
      i = end;
    } else if (ch === ";") {
      flushSegment(false);
    } else if (ch === "|") {
      if (source[i + 1] === "|") {
        i += 1;
        flushSegment(false);
      } else if (source[i + 1] === "&") {
        i += 1;
        flushSegment(true);
      } else {
        flushSegment(true);
      }
    } else if (ch === "&") {
      if (source[i + 1] === "&") {
        i += 1;
        flushSegment(false);
      } else if (hasToken && (buf.endsWith(">") || buf.endsWith("<"))) {
        buf += ch;
      } else if (source[i + 1] === ">") {
        flushToken();
        buf += "&>";
        hasToken = true;
        i += 1;
      } else {
        flushSegment(false);
      }
    } else if ((ch === "(" || ch === ")") && !hasToken) {
      flushSegment(false);
    } else {
      buf += ch;
      hasToken = true;
    }
  }

  flushSegment(false);
  return { segments, substitutions };
}

function commandBasename(raw: string): string {
  const slash = Math.max(raw.lastIndexOf("/"), raw.lastIndexOf("\\"));
  const base = (slash >= 0 ? raw.slice(slash + 1) : raw).toLowerCase();
  if (base.endsWith(".exe") || base.endsWith(".cmd") || base.endsWith(".bat")) {
    return base.slice(0, -4);
  }
  return base;
}

function shellQuoteToken(value: string): string {
  if (value.length === 0) return "''";
  let needsQuote = false;
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i]!;
    if (
      isWhitespaceChar(ch) ||
      ch === "\n" ||
      ch === "\r" ||
      ch === "'" ||
      ch === '"' ||
      ch === "\\" ||
      ch === ";" ||
      ch === "&" ||
      ch === "|" ||
      ch === "<" ||
      ch === ">" ||
      ch === "(" ||
      ch === ")" ||
      ch === "{" ||
      ch === "}" ||
      ch === "$" ||
      ch === "`" ||
      ch === "#" ||
      ch === "*" ||
      ch === "?" ||
      ch === "~"
    ) {
      needsQuote = true;
      break;
    }
  }
  if (!needsQuote) return value;
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function formatArgv(parts: ReadonlyArray<unknown>): string | undefined {
  const tokens: Array<string> = [];
  for (const part of parts) {
    if (typeof part !== "string") continue;
    tokens.push(shellQuoteToken(part));
  }
  const joined = tokens.join(" ").trim();
  return joined.length > 0 ? joined : undefined;
}

function commandStringFromField(value: unknown): string | undefined {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  if (Array.isArray(value)) {
    return formatArgv(value);
  }
  return undefined;
}

export function extractShellCommandFromToolInput(input: unknown, depth = 0): string | undefined {
  if (depth >= MAX_INPUT_DEPTH) return undefined;
  const direct = commandStringFromField(input);
  if (direct !== undefined) return direct;
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return undefined;
  }
  const record = input as Record<string, unknown>;
  const directCommand =
    typeof record.command === "string" && record.command.trim().length > 0
      ? record.command.trim()
      : undefined;
  const directArgs = commandStringFromField(record.args);
  if (directCommand !== undefined) {
    return directArgs !== undefined
      ? `${shellQuoteToken(directCommand)} ${directArgs}`
      : directCommand;
  }
  for (const key of ["command", "cmd", "script", "argv", "commandLine", "CommandLine"] as const) {
    const found = commandStringFromField(record[key]);
    if (found !== undefined) return found;
  }
  const executable = typeof record.executable === "string" ? record.executable.trim() : undefined;
  if (executable) {
    return directArgs ? `${shellQuoteToken(executable)} ${directArgs}` : executable;
  }
  for (const nestedKey of ["input", "rawInput", "arguments"] as const) {
    if (record[nestedKey] !== undefined) {
      const nested = extractShellCommandFromToolInput(record[nestedKey], depth + 1);
      if (nested !== undefined) return nested;
    }
  }
  return undefined;
}

function hasShortFlagChar(flag: string, target: string): boolean {
  return flag.length >= 2 && flag[0] === "-" && flag[1] !== "-" && flag.includes(target);
}

function unwrapCommandPrefix(tokens: ReadonlyArray<ShellToken>): {
  readonly tokens: ReadonlyArray<ShellToken>;
  readonly nestedScripts: ReadonlyArray<string>;
} {
  let idx = 0;
  const nestedScripts: Array<string> = [];

  while (idx < tokens.length) {
    const current = tokens[idx]!;
    if (!current.quoted && (current.text === "{" || current.text === "}")) {
      idx += 1;
      continue;
    }
    if (isEnvAssignmentToken(current)) {
      idx += 1;
      continue;
    }
    const exec = commandBasename(current.text);
    if (exec === "command") {
      idx += 1;
      let queryOnly = false;
      while (idx < tokens.length && tokens[idx]!.text.startsWith("-")) {
        const flag = tokens[idx]!.text;
        idx += 1;
        if (flag === "--") break;
        if (hasShortFlagChar(flag, "v") || hasShortFlagChar(flag, "V")) {
          queryOnly = true;
        }
      }
      if (queryOnly) return { tokens: [], nestedScripts };
      continue;
    }
    if (COMMAND_PREFIXES.has(exec)) {
      idx += 1;
      if (exec === "nice") {
        while (idx < tokens.length && tokens[idx]!.text.startsWith("-")) {
          const flag = tokens[idx]!.text;
          idx += 1;
          if (flag === "-n" || flag === "--adjustment") idx += 1;
        }
      } else if (exec === "time" && tokens[idx]?.text === "-p") {
        idx += 1;
      }
      continue;
    }
    if (exec === "env") {
      idx += 1;
      while (idx < tokens.length) {
        const arg = tokens[idx]!;
        if (isEnvAssignmentToken(arg)) {
          idx += 1;
          continue;
        }
        if (arg.text === "-S" || arg.text === "--split-string") {
          const splitArg = tokens[idx + 1]?.text;
          if (splitArg !== undefined) nestedScripts.push(splitArg);
          idx += 2;
          continue;
        }
        if (arg.text.startsWith("--split-string=")) {
          nestedScripts.push(arg.text.slice("--split-string=".length));
          idx += 1;
          continue;
        }
        if (arg.text === "--") {
          idx += 1;
          break;
        }
        if (arg.text.startsWith("-") && arg.text.length > 1) {
          idx += ENV_VALUE_FLAGS.has(arg.text) ? 2 : 1;
          continue;
        }
        break;
      }
      continue;
    }
    if (PRIVILEGE_WRAPPERS.has(exec)) {
      idx += 1;
      while (idx < tokens.length) {
        const arg = tokens[idx]!;
        if (isEnvAssignmentToken(arg)) {
          idx += 1;
          continue;
        }
        if (arg.text === "--") {
          idx += 1;
          break;
        }
        if (arg.text.startsWith("-") && arg.text.length > 1) {
          idx += SUDO_VALUE_FLAGS.has(arg.text) ? 2 : 1;
          continue;
        }
        break;
      }
      continue;
    }
    if (exec === "timeout") {
      idx += 1;
      while (idx < tokens.length && tokens[idx]!.text.startsWith("-")) {
        const flag = tokens[idx]!.text;
        idx += TIMEOUT_VALUE_FLAGS.has(flag) ? 2 : 1;
        if (flag === "--") break;
      }
      if (idx < tokens.length) idx += 1;
      continue;
    }
    if (exec === "xargs") {
      idx += 1;
      while (idx < tokens.length && tokens[idx]!.text.startsWith("-")) {
        const flag = tokens[idx]!.text;
        idx += XARGS_VALUE_FLAGS.has(flag) ? 2 : 1;
        if (flag === "--") break;
      }
      continue;
    }
    break;
  }

  return { tokens: tokens.slice(idx), nestedScripts };
}

function extractWrappedScripts(tokens: ReadonlyArray<ShellToken>): ReadonlyArray<string> {
  if (tokens.length === 0) return [];
  const exec = commandBasename(tokens[0]!.text);

  if (exec === "eval") {
    const body = tokens
      .slice(1)
      .map((token) => token.text)
      .join(" ")
      .trim();
    return body.length > 0 ? [body] : [];
  }

  if (POSIX_SHELLS.has(exec)) {
    for (let i = 1; i < tokens.length; i += 1) {
      const flag = tokens[i]!.text;
      if (flag === "--") break;
      if (flag === "-o" || flag === "+o") {
        i += 1;
        continue;
      }
      if (hasShortFlagChar(flag, "c")) {
        const script = tokens[i + 1]?.text;
        return script !== undefined && script.trim().length > 0 ? [script] : [];
      }
    }
    return [];
  }

  if (exec === "cmd") {
    for (let i = 1; i < tokens.length; i += 1) {
      const flag = tokens[i]!.text.toLowerCase();
      if (flag === "/c" || flag === "/k") {
        const rest = tokens.slice(i + 1);
        if (rest.length === 0) return [];
        if (rest.length === 1) return [rest[0]!.text];
        return [rest.map((t) => (t.quoted ? shellQuoteToken(t.text) : t.text)).join(" ")];
      }
    }
    return [];
  }

  if (exec === "powershell" || exec === "pwsh") {
    for (let i = 1; i < tokens.length; i += 1) {
      const flag = tokens[i]!.text.toLowerCase();
      if (flag === "-command" || flag === "-c") {
        const rest = tokens.slice(i + 1);
        if (rest.length === 0) return [];
        if (rest.length === 1) return [rest[0]!.text];
        return [rest.map((t) => (t.quoted ? shellQuoteToken(t.text) : t.text)).join(" ")];
      }
    }
    return [];
  }

  return [];
}

function classifyGitCommand(args: ReadonlyArray<ShellToken>): ShellCommandSafetyDecision {
  let idx = 0;
  while (idx < args.length) {
    const arg = args[idx]!.text;
    if (arg === "--") {
      idx += 1;
      break;
    }
    if (!arg.startsWith("-")) break;
    if (GIT_GLOBAL_VALUE_FLAGS.has(arg)) {
      idx += 2;
    } else {
      idx += 1;
    }
  }
  if (idx >= args.length) return SAFE_DECISION;
  const subcommand = args[idx]!.text;
  const subArgs = args.slice(idx + 1);

  if (subcommand === "push") {
    let pastDoubleDash = false;
    for (let i = 0; i < subArgs.length; i += 1) {
      const arg = subArgs[i]!.text;
      if (!pastDoubleDash) {
        if (arg === "--") {
          pastDoubleDash = true;
          continue;
        }
        if (
          arg === "--force" ||
          arg === "--force-with-lease" ||
          arg.startsWith("--force-with-lease=") ||
          arg === "--force-if-includes" ||
          hasShortFlagChar(arg, "f")
        ) {
          return destructive(`Force push rewrites remote history (git push ${arg})`);
        }
        if (GIT_PUSH_VALUE_FLAGS.has(arg)) {
          i += 1;
          continue;
        }
        if (arg.startsWith("-")) continue;
      }
      if (!arg.includes("://") && (arg.startsWith("+") || arg.includes(":+"))) {
        return destructive(`Force refspec push rewrites remote branch (${arg})`);
      }
    }
    return SAFE_DECISION;
  }

  if (subcommand === "reset") {
    for (const token of subArgs) {
      if (token.text === "--") break;
      if (token.text === "--hard") {
        return destructive("git reset --hard discards uncommitted working tree changes");
      }
    }
    return SAFE_DECISION;
  }

  if (subcommand === "clean") {
    for (const token of subArgs) {
      if (token.text === "--") break;
      if (token.text === "--force" || hasShortFlagChar(token.text, "f")) {
        return destructive(`git clean ${token.text} permanently deletes untracked files`);
      }
    }
    return SAFE_DECISION;
  }

  if (subcommand === "branch") {
    let hasDelete = false;
    let hasForce = false;
    for (const token of subArgs) {
      if (token.text === "--") break;
      if (hasShortFlagChar(token.text, "D")) {
        return destructive(`git branch ${token.text} force-deletes branches`);
      }
      if (token.text === "--delete" || hasShortFlagChar(token.text, "d")) hasDelete = true;
      if (token.text === "--force" || hasShortFlagChar(token.text, "f")) hasForce = true;
    }
    if (hasDelete && hasForce) {
      return destructive("git branch --delete --force force-deletes branches");
    }
    return SAFE_DECISION;
  }

  if (subcommand === "checkout") {
    let pastDoubleDash = false;
    for (const token of subArgs) {
      if (token.text === "--") {
        pastDoubleDash = true;
        continue;
      }
      if ((pastDoubleDash || !token.text.startsWith("-")) && isWholeTreeTarget(token.text)) {
        return destructive("git checkout . discards uncommitted working tree changes");
      }
    }
    return SAFE_DECISION;
  }

  if (subcommand === "restore") {
    let stagedOnly = false;
    let worktreeExplicit = false;
    let targetsWholeTree = false;
    let pastDoubleDash = false;
    for (const token of subArgs) {
      const arg = token.text;
      if (!pastDoubleDash && arg === "--") {
        pastDoubleDash = true;
        continue;
      }
      if (!pastDoubleDash && arg.startsWith("-")) {
        if (arg === "--staged" || hasShortFlagChar(arg, "S")) stagedOnly = true;
        if (arg === "--worktree" || hasShortFlagChar(arg, "W")) worktreeExplicit = true;
        continue;
      }
      if (isWholeTreeTarget(arg)) targetsWholeTree = true;
    }
    if (targetsWholeTree && (!stagedOnly || worktreeExplicit)) {
      return destructive("git restore . discards uncommitted working tree changes");
    }
    return SAFE_DECISION;
  }

  return SAFE_DECISION;
}

function isWholeTreeTarget(target: string): boolean {
  return target === "." || target === "./" || target === "/";
}

function isSafeTempTarget(target: string): boolean {
  const normalized = target.replaceAll("\\", "/").replace(/\/+$/u, "");
  if (normalized.length === 0) return false;
  const segments = normalized.split("/");
  if (segments.includes("..")) return false;

  let rest: string | undefined;
  if (normalized.startsWith("/tmp/")) {
    rest = normalized.slice("/tmp/".length);
  } else if (normalized.startsWith("$TMPDIR/")) {
    rest = normalized.slice("$TMPDIR/".length);
  } else if (normalized.startsWith("${TMPDIR}/")) {
    rest = normalized.slice("${TMPDIR}/".length);
  }
  if (rest === undefined || rest.length === 0 || rest === "." || rest === "*") {
    return false;
  }
  if (rest.includes("$")) return false;
  return true;
}

function classifyRmCommand(args: ReadonlyArray<ShellToken>): ShellCommandSafetyDecision {
  let recursive = false;
  let force = false;
  const targets: Array<string> = [];
  let pastDoubleDash = false;

  for (const token of args) {
    const arg = token.text;
    if (!pastDoubleDash && arg === "--") {
      pastDoubleDash = true;
      continue;
    }
    if (!pastDoubleDash && arg.startsWith("-") && arg.length > 1) {
      if (arg === "--recursive" || hasShortFlagChar(arg, "r") || hasShortFlagChar(arg, "R")) {
        recursive = true;
      }
      if (arg === "--force" || hasShortFlagChar(arg, "f")) {
        force = true;
      }
      continue;
    }
    targets.push(arg);
  }

  if (recursive && force) {
    if (targets.length > 0 && targets.every(isSafeTempTarget)) {
      return SAFE_DECISION;
    }
    return destructive("Recursive forced deletion (rm -rf) outside temporary scratch directories");
  }

  if (
    recursive &&
    targets.some(
      (target) => target === "/" || target === "/*" || target === "~" || target === "$HOME",
    )
  ) {
    return destructive("Recursive rm targets root or home directory");
  }

  return SAFE_DECISION;
}

function classifyChmodCommand(args: ReadonlyArray<ShellToken>): ShellCommandSafetyDecision {
  let recursive = false;
  let worldWritable = false;
  let broadTarget = false;
  let pastDoubleDash = false;

  for (const token of args) {
    const arg = token.text;
    if (!pastDoubleDash && arg === "--") {
      pastDoubleDash = true;
      continue;
    }
    if (!pastDoubleDash && arg.startsWith("-") && arg.length > 1) {
      if (arg === "--recursive" || hasShortFlagChar(arg, "R")) {
        recursive = true;
      }
      continue;
    }
    if (
      arg === "777" ||
      arg === "0777" ||
      arg === "a+rwx" ||
      arg === "ugo+rwx" ||
      arg === "a=rwx" ||
      arg === "000" ||
      arg === "0000"
    ) {
      worldWritable = true;
    }
    if (BROAD_PERM_TARGET_PATHS.has(arg)) {
      broadTarget = true;
    }
  }

  if (recursive && worldWritable) {
    return destructive("Recursive world-writable or zero permission change (chmod -R)");
  }
  if ((recursive || worldWritable) && broadTarget) {
    return destructive("chmod targets a system root or critical system directory");
  }
  return SAFE_DECISION;
}

function classifySegment(segment: ShellSegment): ShellCommandSafetyDecision {
  const { tokens } = unwrapCommandPrefix(segment.tokens);
  if (tokens.length === 0) return SAFE_DECISION;
  const exec = commandBasename(tokens[0]!.text);
  const args = tokens.slice(1);

  if (exec === "git") {
    return classifyGitCommand(args);
  }
  if (exec === "rm") {
    return classifyRmCommand(args);
  }
  if (exec === "dd") {
    for (const token of args) {
      if (token.text.startsWith("of=/dev/") && !SAFE_DEV_OUTPUT_TARGETS.has(token.text.slice(3))) {
        return destructive(`dd writes directly to device (${token.text})`);
      }
    }
    return SAFE_DECISION;
  }
  if (exec === "mkfs" || exec.startsWith("mkfs.")) {
    return destructive(`Filesystem format command (${exec})`);
  }
  if (DISK_WIPE_TOOLS.has(exec)) {
    return destructive(`Disk partition or wipe command (${exec})`);
  }
  if (exec === "chmod") {
    return classifyChmodCommand(args);
  }
  if (SQL_CLI_TOOLS.has(exec)) {
    for (const token of args) {
      const match = DESTRUCTIVE_SQL_PATTERN.exec(token.text);
      if (match !== null) {
        return destructive(`Destructive SQL statement (${match[0].toUpperCase()})`);
      }
    }
    return SAFE_DECISION;
  }

  const firstUpper = tokens[0]!.text.toUpperCase();
  if (firstUpper === "DROP" || firstUpper === "TRUNCATE") {
    const joined = tokens.map((t) => t.text).join(" ");
    const match = DESTRUCTIVE_SQL_PATTERN.exec(joined);
    if (match !== null) {
      return destructive(`Destructive SQL statement (${match[0].toUpperCase()})`);
    }
  }

  return SAFE_DECISION;
}

function classifyInternal(command: string, depth: number): ShellCommandSafetyDecision {
  if (depth >= MAX_UNWRAP_DEPTH || command.trim().length === 0) {
    return SAFE_DECISION;
  }

  const { segments, substitutions } = scanShellSegments(command);
  let pipelineHasRemoteFetch = false;
  let pipelineSqlArgs: Array<string> = [];

  for (const segment of segments) {
    if (!segment.pipedFromPrevious) {
      pipelineHasRemoteFetch = false;
      pipelineSqlArgs = [];
    }

    const unwrapped = unwrapCommandPrefix(segment.tokens);
    const exec = unwrapped.tokens.length > 0 ? commandBasename(unwrapped.tokens[0]!.text) : "";

    if (segment.pipedFromPrevious) {
      if (pipelineHasRemoteFetch && POSIX_SHELLS.has(exec)) {
        return destructive(`Remote script piped directly to shell (| ${exec})`);
      }
      if (SQL_CLI_TOOLS.has(exec)) {
        for (const text of pipelineSqlArgs) {
          const match = DESTRUCTIVE_SQL_PATTERN.exec(text);
          if (match !== null) {
            return destructive(`Destructive SQL piped to ${exec} (${match[0].toUpperCase()})`);
          }
        }
      }
      if (POSIX_SHELLS.has(exec)) {
        for (const text of pipelineSqlArgs) {
          const nested = classifyInternal(text, depth + 1);
          if (nested.risk === "destructive") return nested;
        }
      }
    }

    if (REMOTE_FETCH_TOOLS.has(exec)) {
      pipelineHasRemoteFetch = true;
    }
    if (exec === "echo" || exec === "printf" || exec === "cat") {
      for (const arg of unwrapped.tokens.slice(1)) {
        pipelineSqlArgs.push(arg.text);
      }
    }

    const direct = classifySegment(segment);
    if (direct.risk === "destructive") return direct;

    for (const nested of unwrapped.nestedScripts) {
      const decision = classifyInternal(nested, depth + 1);
      if (decision.risk === "destructive") return decision;
    }

    for (const wrapped of extractWrappedScripts(unwrapped.tokens)) {
      const decision = classifyInternal(wrapped, depth + 1);
      if (decision.risk === "destructive") return decision;
    }
  }

  for (const sub of substitutions) {
    const decision = classifyInternal(sub, depth + 1);
    if (decision.risk === "destructive") return decision;
  }

  return SAFE_DECISION;
}

export function classifyShellCommand(command: string): ShellCommandSafetyDecision {
  return classifyInternal(command, 0);
}
