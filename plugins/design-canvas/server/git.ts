import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export interface DesignGit {
  tracked: boolean;
  dirty: boolean;
  /** Last commit time in ms since the epoch, or null when git has no commit for the folder. */
  committedAt: number | null;
}

async function git(root: string, args: string[]): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync("git", ["-C", root, ...args], {
      timeout: 8000,
      maxBuffer: 2_000_000,
    });
    return stdout;
  } catch {
    return null;
  }
}

function slugFromDesignPath(file: string): string | null {
  const normalized = file.replace(/\\/g, "/");
  if (!normalized.startsWith("design/")) return null;
  const slug = normalized.slice("design/".length).split("/")[0];
  return slug || null;
}

/** Git state of each design folder, used to keep checkout copies from looking recent. */
export async function readDesignGit(root: string, slugs: string[]): Promise<Map<string, DesignGit>> {
  const result = new Map<string, DesignGit>();
  const fallback = (): DesignGit => ({ tracked: false, dirty: true, committedAt: null });
  for (const slug of slugs) result.set(slug, fallback());
  if (slugs.length === 0) return result;

  const inside = await git(root, ["rev-parse", "--is-inside-work-tree"]);
  if (inside?.trim() !== "true") return result;

  const [trackedOut, statusOut] = await Promise.all([
    git(root, ["ls-files", "--", "design"]),
    git(root, ["status", "--porcelain", "--", "design"]),
  ]);
  const tracked = new Set<string>();
  for (const line of (trackedOut ?? "").split("\n")) {
    const slug = slugFromDesignPath(line.trim());
    if (slug) tracked.add(slug);
  }
  const dirty = new Set<string>();
  for (const line of (statusOut ?? "").split("\n")) {
    const path = line.slice(3).trim().replace(/\\/g, "/");
    const renamed = path.includes(" -> ") ? path.split(" -> ").pop()! : path;
    const slug = slugFromDesignPath(renamed);
    if (slug) dirty.add(slug);
  }

  await Promise.all(
    slugs.map(async (slug) => {
      const isTracked = tracked.has(slug);
      const isDirty = dirty.has(slug) || !isTracked;
      let committedAt: number | null = null;
      if (isTracked) {
        const stamp = await git(root, ["log", "-1", "--format=%ct", "--", `design/${slug}`]);
        const seconds = Number(stamp?.trim());
        if (Number.isFinite(seconds) && seconds > 0) committedAt = Math.round(seconds * 1000);
      }
      result.set(slug, { tracked: isTracked, dirty: isDirty, committedAt });
    }),
  );
  return result;
}

/** A design that arrived with the checkout and has not been edited in this workspace. */
export function isInherited(git: DesignGit, workspaceCreatedAt: number | null): boolean {
  if (!git.tracked || git.dirty || git.committedAt === null || workspaceCreatedAt === null) return false;
  return git.committedAt < workspaceCreatedAt;
}

export function designRecency(mtime: number, git: DesignGit): number {
  if (git.tracked && !git.dirty && git.committedAt !== null) return git.committedAt;
  return mtime;
}
