import { describe, expect, it } from "vitest";
import { HUB_ID, readStoredHost, selectedHost, storeHost, tasksHref } from "../../client/src/lib/selected-host";

describe("selectedHost", () => {
  it("prefers ?host= from the URL", () => {
    expect(selectedHost("?host=beta", "gamma")).toBe("beta");
  });

  it("falls back to the stored node, then the hub", () => {
    expect(selectedHost("", "gamma")).toBe("gamma");
    expect(selectedHost("", null)).toBe(HUB_ID);
  });

  it("ignores a malformed ?host=", () => {
    expect(selectedHost("?host=../etc", null)).toBe(HUB_ID);
    expect(selectedHost("?host=Beta", "gamma")).toBe("gamma");
  });
});

describe("tasksHref", () => {
  it("names the hub explicitly too, so the Builder never falls back to the stored node (B2 review r7 #1)", () => {
    expect(tasksHref(HUB_ID)).toBe("/tasks?host=local");
    expect(tasksHref("beta")).toBe("/tasks?host=beta");
  });
});

describe("storage", () => {
  it("never throws without localStorage", () => {
    expect(() => storeHost("beta")).not.toThrow();
    expect(readStoredHost()).toBeNull();
  });
});
