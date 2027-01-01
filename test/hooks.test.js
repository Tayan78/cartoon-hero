// Claude Codes hooks (.claude/hooks/vakt.mjs) mot ett tillfälligt git-repo, med kommandona ur settings.json.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const SETTINGS = JSON.parse(readFileSync(new URL("../.claude/settings.json", import.meta.url), "utf8"));
const OLD = "worker/migrations/0001_a.sql";

function repo(t) {
  const dir = mkdtempSync(join(tmpdir(), "vakt-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...a) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...a], { cwd: dir, stdio: "pipe" });
  const write = (file, text) => {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  };
  cpSync(new URL("../.claude/hooks", import.meta.url), join(dir, ".claude/hooks"), { recursive: true });
  write(OLD, "SELECT 1;");
  write("public/app.js", "1");
  write("public/sw.js", 'const VERSION = "v9";');
  git("init", "-q", "-b", "master");
  git("add", ".");
  git("commit", "-qm", "start");
  git("checkout", "-qb", "gren");
  const run = (event, input = {}) => {
    const out = execFileSync("sh", ["-c", SETTINGS.hooks[event][0].hooks[0].command], {
      cwd: dir, input: JSON.stringify(input), encoding: "utf8", env: { ...process.env, CLAUDE_PROJECT_DIR: dir },
    });
    return out ? JSON.parse(out) : null;
  };
  return { git, write, edit: (file) => run("PreToolUse", { tool_input: { file_path: join(dir, file) } }), stop: (input) => run("Stop", input) };
}

test("en migration på master går inte att ändra, en ny går bra", (t) => {
  const r = repo(t);
  assert.equal(r.edit(OLD).hookSpecificOutput.permissionDecision, "deny");
  r.write("worker/migrations/0002_b.sql", "SELECT 2;");
  r.git("add", ".");
  r.git("commit", "-qm", "ny");
  assert.equal(r.edit("worker/migrations/0002_b.sql"), null);
  assert.equal(r.edit("public/app.js"), null);
  assert.equal(r.stop(), null);
});

test("en migration som ändrats eller tagits bort via skalet fångas vid stopp", (t) => {
  const r = repo(t);
  r.write(OLD, "SELECT 3;");
  assert.match(r.stop().reason, /0001_a\.sql/);
  r.git("rm", "-qf", OLD);
  assert.match(r.stop().reason, /0001_a\.sql/);
});

test("ändrad public/ kräver högre VERSION än master", (t) => {
  const r = repo(t);
  assert.equal(r.stop(), null);
  r.write("public/ny.js", "2"); // ospårad
  assert.match(r.stop().reason, /ny\.js.*Höj till v10/);
  r.git("add", ".");
  r.git("commit", "-qm", "app"); // incheckad
  assert.equal(r.stop().decision, "block");
  assert.equal(r.stop({ stop_hook_active: true }), null, "påminner bara en gång");
  r.write("public/sw.js", 'const VERSION = "v10";');
  assert.equal(r.stop(), null);
});
