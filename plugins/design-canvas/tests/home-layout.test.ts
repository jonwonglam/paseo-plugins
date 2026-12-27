import { describe, expect, test } from "vitest";
import { homeLayoutSettings, sectionOpen, withSectionOpen } from "../shared/home-layout";

describe("home layout", () => {
  test("defaults every section to open and can collapse one", () => {
    const layout = homeLayoutSettings.schema.parse({});
    expect(sectionOpen(layout, "recent")).toBe(true);
    expect(sectionOpen(layout, "earlier")).toBe(true);
    expect(sectionOpen(layout, "archived")).toBe(true);
    const collapsed = withSectionOpen(layout, "earlier", false);
    expect(sectionOpen(collapsed, "earlier")).toBe(false);
    expect(sectionOpen(collapsed, "recent")).toBe(true);
  });
});
