import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";
import { slugSchema } from "./design";

export const archivedDesignSchema = z.object({
  project: z.string().min(1),
  slug: slugSchema,
});
export type ArchivedDesign = z.infer<typeof archivedDesignSchema>;

/** Host-wide archive list, so the same mock stays hidden in every worktree of a project. */
export const archiveSettings = defineSettings({
  id: "archive",
  scope: "host",
  version: 1,
  schema: z.object({
    archived: z.array(archivedDesignSchema).default([]),
  }),
});

export function archiveKey(project: string, slug: string): string {
  return `${project}\0${slug}`;
}

export function archivedSet(entries: readonly ArchivedDesign[] | undefined): Set<string> {
  return new Set((entries ?? []).map((entry) => archiveKey(entry.project, entry.slug)));
}

export function isArchived(entries: readonly ArchivedDesign[] | undefined, project: string, slug: string): boolean {
  return archivedSet(entries).has(archiveKey(project, slug));
}

export function withArchived(
  entries: readonly ArchivedDesign[],
  project: string,
  slug: string,
  archived: boolean,
): ArchivedDesign[] {
  return withArchivedMany(entries, [{ project, slug }], archived);
}

export function withArchivedMany(
  entries: readonly ArchivedDesign[],
  designs: readonly { project: string; slug: string }[],
  archived: boolean,
): ArchivedDesign[] {
  const keys = new Set(designs.map((design) => archiveKey(design.project, design.slug)));
  const next = entries.filter((entry) => !keys.has(archiveKey(entry.project, entry.slug)));
  if (archived) {
    const seen = new Set(next.map((entry) => archiveKey(entry.project, entry.slug)));
    for (const design of designs) {
      const key = archiveKey(design.project, design.slug);
      if (seen.has(key)) continue;
      seen.add(key);
      next.push({ project: design.project, slug: design.slug });
    }
  }
  return next;
}
