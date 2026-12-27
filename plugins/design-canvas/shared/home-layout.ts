import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

/** Device layout for the design home sections. Survives reloads on this machine. */
export const homeLayoutSettings = defineSettings({
  id: "home-layout",
  scope: "device",
  version: 1,
  schema: z.object({
    recentOpen: z.boolean().default(true),
    earlierOpen: z.boolean().default(true),
    archivedOpen: z.boolean().default(true),
  }),
});

export type HomeLayout = z.infer<typeof homeLayoutSettings.schema>;
export type HomeSection = "recent" | "earlier" | "archived";

export function sectionOpen(layout: HomeLayout, section: HomeSection): boolean {
  if (section === "recent") return layout.recentOpen;
  if (section === "earlier") return layout.earlierOpen;
  return layout.archivedOpen;
}

export function withSectionOpen(layout: HomeLayout, section: HomeSection, open: boolean): HomeLayout {
  if (section === "recent") return { ...layout, recentOpen: open };
  if (section === "earlier") return { ...layout, earlierOpen: open };
  return { ...layout, archivedOpen: open };
}
