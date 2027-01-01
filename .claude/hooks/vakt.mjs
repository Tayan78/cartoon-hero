// Hooks för Claude Code (kopplas in i .claude/settings.json).
//   före-ändring: stoppar Edit/Write i en migration som redan finns på master.
//   vid-stopp:    påminner om VERSION i public/sw.js och fångar migrationer som ändrats via skalet.
// Hittas ingen master att jämföra med släpps allt igenom.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";

const input = JSON.parse(readFileSync(0, "utf8") || "{}");
const root = realpathSync(process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd());
const git = (...args) => {
  try {
    return execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return null;
  }
};
const list = (out) => (out ?? "").split("\0").filter(Boolean);
const MIGRATIONS = ["worker/migrations", "worker/migrations-catalog"];
const ADVICE = "Den körs inte igen i databasen. Skapa nästa nummer i samma mapp, med en .down.sql i worker/rollback/.";

const master = ["origin/master", "master"].find((ref) => git("rev-parse", "--verify", "--quiet", `${ref}^{commit}`));
if (!master) process.exit(0);

if (process.argv[2] === "före-ändring") {
  const path = input.tool_input?.file_path;
  if (!path) process.exit(0);
  const full = resolve(root, path);
  const dir = existsSync(dirname(full)) ? realpathSync(dirname(full)) : dirname(full);
  const file = relative(root, join(dir, basename(full))).split(sep).join("/");
  if (MIGRATIONS.includes(dirname(file)) && file.endsWith(".sql") && git("cat-file", "-e", `${master}:${file}`) !== null) {
    console.log(JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: `${file} finns redan på master. ${ADVICE}`,
      },
    }));
  }
} else if (process.argv[2] === "vid-stopp" && !input.stop_hook_active) {
  const base = git("merge-base", master, "HEAD")?.trim();
  if (!base) process.exit(0);
  const problems = [];

  const migrations = list(git("diff", "--name-only", "--no-renames", "--diff-filter=MDT", "-z", base, "--", ...MIGRATIONS)).filter((f) => f.endsWith(".sql"));
  if (migrations.length) problems.push(`Migrationer som redan finns på master är ändrade eller borttagna: ${migrations.join(", ")}. ${ADVICE} Återställ dem, eller fråga användaren om ändringen är avsiktlig.`);

  const changed = [
    ...list(git("diff", "--name-only", "-z", base, "--", "public")),
    ...list(git("ls-files", "--others", "--exclude-standard", "-z", "--", "public")),
  ].filter((f) => !f.endsWith(".md"));
  const version = (text) => Number(text?.match(/VERSION\s*=\s*["']v(\d+)["']/)?.[1] ?? NaN);
  const sw = join(root, "public/sw.js");
  const now = version(existsSync(sw) ? readFileSync(sw, "utf8") : "");
  const before = version(git("show", `${master}:public/sw.js`));
  if (changed.length && now <= before) {
    const names = changed.slice(0, 5).join(", ") + (changed.length > 5 ? ` och ${changed.length - 5} till` : "");
    problems.push(`public/ är ändrad (${names}) men VERSION i public/sw.js är v${now} och master har v${before}. Höj till v${before + 1}. Nya filer som appen laddar ska också in i SHELL.`);
  }
  if (problems.length) console.log(JSON.stringify({ decision: "block", reason: problems.join("\n") }));
}
