import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { designRecency, isInherited, readDesignGit } from "../server/git";

const execFileAsync = promisify(execFile);

let root: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "design-canvas-git-"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function git(args: string[]): Promise<void> {
  await execFileAsync("git", ["-C", root, ...args]);
}

async function makeDesign(slug: string, body: string): Promise<void> {
  const dir = path.join(root, "design", slug);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, "design.json"), JSON.stringify({ version: 1, title: slug, kind: "prototype", artboards: [{ id: "a", title: "A", file: "a.html", width: 400 }] }));
  await writeFile(path.join(dir, "a.html"), body);
}

describe("design git state", () => {
  test("treats a clean committed design as inherited in a later workspace", async () => {
    await git(["init"]);
    await git(["config", "user.email", "design@example.com"]);
    await git(["config", "user.name", "Design"]);
    await makeDesign("old-mock", "<p>Old</p>");
    await git(["add", "design/old-mock"]);
    await git(["commit", "-m", "add mock"]);
    const gitState = await readDesignGit(root, ["old-mock"]);
    const info = gitState.get("old-mock")!;
    expect(info.tracked).toBe(true);
    expect(info.dirty).toBe(false);
    expect(info.committedAt).toBeGreaterThan(0);
    expect(isInherited(info, (info.committedAt ?? 0) + 60_000)).toBe(true);
    expect(isInherited(info, (info.committedAt ?? 0) - 60_000)).toBe(false);
    expect(designRecency(Date.now(), info)).toBe(info.committedAt);
  });

  test("keeps an edited or untracked design in recents", async () => {
    await git(["init"]);
    await git(["config", "user.email", "design@example.com"]);
    await git(["config", "user.name", "Design"]);
    await makeDesign("old-mock", "<p>Old</p>");
    await git(["add", "design/old-mock"]);
    await git(["commit", "-m", "add mock"]);
    await makeDesign("old-mock", "<p>Edited</p>");
    await makeDesign("fresh", "<p>New</p>");
    const gitState = await readDesignGit(root, ["old-mock", "fresh"]);
    expect(gitState.get("old-mock")?.dirty).toBe(true);
    expect(isInherited(gitState.get("old-mock")!, Date.now() + 60_000)).toBe(false);
    expect(gitState.get("fresh")?.tracked).toBe(false);
    expect(isInherited(gitState.get("fresh")!, Date.now() + 60_000)).toBe(false);
  });
});
