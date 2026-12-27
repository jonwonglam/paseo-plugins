import { describe, expect, test } from "vitest";
import { byRecent, designMatches, designSection } from "../shared/menu";

describe("canvas design menu", () => {
  test("groups archived, inherited, and recent designs", () => {
    expect(designSection({ archived: true, inherited: true })).toBe("archived");
    expect(designSection({ inherited: true })).toBe("earlier");
    expect(designSection({})).toBe("recent");
  });

  test("filters by title or slug and sorts newest first", () => {
    expect(designMatches({ title: "Lift Up · Join link", slug: "group-join-testflight" }, "join")).toBe(true);
    expect(designMatches({ title: "Pricing", slug: "pricing" }, "lift")).toBe(false);
    const sorted = [
      { title: "Old", updatedAt: 1 },
      { title: "New", updatedAt: 9 },
    ].sort(byRecent);
    expect(sorted.map((design) => design.title)).toEqual(["New", "Old"]);
  });
});
