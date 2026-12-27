import { describe, expect, test } from "vitest";
import { designCardNativeId, parseDesignCardNativeId } from "../client/files";

describe("design card ids", () => {
  test("round-trips a workspace and slug", () => {
    const id = designCardNativeId("wks_06eeaaf88f452a87", "group-join-testflight");
    expect(parseDesignCardNativeId(id)).toEqual({ workspaceId: "wks_06eeaaf88f452a87", slug: "group-join-testflight" });
    expect(parseDesignCardNativeId("other")).toBeNull();
  });
});
