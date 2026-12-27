import { describe, expect, test } from "vitest";
import { archiveKey, isArchived, withArchived, withArchivedMany } from "../shared/archive";

describe("archive list", () => {
  test("adds and removes a project design without duplicating it", () => {
    const first = withArchived([], "TideScribe M3", "liftup-oauth", true);
    expect(isArchived(first, "TideScribe M3", "liftup-oauth")).toBe(true);
    expect(isArchived(first, "Helm", "liftup-oauth")).toBe(false);
    const again = withArchived(first, "TideScribe M3", "liftup-oauth", true);
    expect(again).toHaveLength(1);
    expect(archiveKey("TideScribe M3", "liftup-oauth")).toContain("liftup-oauth");
    expect(withArchived(again, "TideScribe M3", "liftup-oauth", false)).toEqual([]);
  });

  test("archives and restores several designs at once", () => {
    const archived = withArchivedMany([], [
      { project: "TideScribe M3", slug: "liftup-oauth" },
      { project: "TideScribe M3", slug: "group-invite-links" },
    ], true);
    expect(archived).toHaveLength(2);
    expect(withArchivedMany(archived, [{ project: "TideScribe M3", slug: "liftup-oauth" }], false)).toEqual([
      { project: "TideScribe M3", slug: "group-invite-links" },
    ]);
    expect(withArchivedMany(archived, [
      { project: "TideScribe M3", slug: "liftup-oauth" },
      { project: "TideScribe M3", slug: "liftup-oauth" },
    ], true)).toHaveLength(2);
  });
});
