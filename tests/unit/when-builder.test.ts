// The When builder (shared/when.ts): every mode writes what the plan's table
// says, readWhen picks the simplest mode that rebuilds the string BYTE FOR
// BYTE, and the property test runs the whole fleet corpus (121 real
// schedules, tests/fixtures/schedule-corpus.txt): parse → mode → build is
// identical, and anything a mode would normalise lands in Advanced unchanged.
import fs from "fs";
import path from "path";
import { describe, expect, it } from "vitest";
import { buildWhen, quietMinute, readWhen, type WhenState } from "@shared/when";

const roundTrip = (expr: string) => {
  const w = readWhen(expr);
  return w.mode === "advanced" ? w.expr : buildWhen(w as WhenState);
};

describe("buildWhen (the plan's table)", () => {
  it.each([
    [{ mode: "interval", unit: "minutes", every: 15, start: 7, minute: 0 }, "7-59/15 * * * *"],
    [{ mode: "interval", unit: "minutes", every: 15, start: 0, minute: 0 }, "*/15 * * * *"],
    [{ mode: "interval", unit: "hours", every: 2, start: 1, minute: 42 }, "42 1-23/2 * * *"],
    [{ mode: "interval", unit: "hours", every: 6, start: 0, minute: 7 }, "7 */6 * * *"],
    [{ mode: "hourly", minute: 30 }, "30 * * * *"],
    [{ mode: "daily", times: [{ hour: 7, minute: 15 }] }, "15 7 * * *"],
    [{ mode: "daily", times: [{ hour: 7, minute: 15 }, { hour: 19, minute: 15 }] }, "15 7,19 * * *"],
    [{ mode: "weekly", days: [1, 2, 3, 4, 5], hour: 7, minute: 15 }, "15 7 * * 1-5"],
    [{ mode: "weekly", days: [0, 6], hour: 8, minute: 0 }, "0 8 * * 0,6"],
    [{ mode: "monthly", days: [1], hour: 3, minute: 0 }, "0 3 1 * *"],
    [{ mode: "monthly", days: [1, 15], hour: 3, minute: 0 }, "0 3 1,15 * *"],
    // r3 minor 4: unsorted / repeated days are written sorted and deduped, so they read back as Monthly
    [{ mode: "monthly", days: [20, 15, 15], hour: 3, minute: 0 }, "0 3 15,20 * *"],
    [{ mode: "yearly", month: 1, day: 1, hour: 0, minute: 0 }, "0 0 1 1 *"],
  ] as [WhenState, string][])("builds %j → %s", (state, expr) => expect(buildWhen(state)).toBe(expr));

  it("a monthly schedule built from unsorted days reads back as monthly (r3 minor 4)", () => {
    expect(readWhen(buildWhen({ mode: "monthly", days: [20, 15], hour: 3, minute: 0 })!).mode).toBe("monthly");
  });

  it("daily with different minutes writes nothing (the UI asks for one line per time)", () => {
    expect(buildWhen({ mode: "daily", times: [{ hour: 7, minute: 15 }, { hour: 19, minute: 0 }] })).toBeNull();
  });
});

describe("readWhen (the simplest mode that is byte-exact)", () => {
  it.each([
    ["7-59/15 * * * *", "interval"],
    ["*/15 * * * *", "interval"],
    ["42 1-23/2 * * *", "interval"],
    ["7 */6 * * *", "interval"],
    ["30 * * * *", "hourly"],
    ["15 7 * * *", "daily"],
    ["15 7,19 * * *", "daily"],
    ["15 7 * * 1-5", "weekly"],
    ["0 8 * * 0,6", "weekly"],
    ["0 3 1 * *", "monthly"],
    ["0 3 1,15 * *", "monthly"],
    ["0 0 1 1 *", "yearly"],
    ["@reboot", "advanced"],
    ["@daily", "advanced"],
    ["9,39 * * * *", "advanced"], // minute list: no mode
    ["00 07 * * *", "advanced"], // leading zeros stay as written
    ["1,2,3,4,5 * * * *", "advanced"], // a mode would normalise this
    ["1-2 * * * *", "advanced"], // ditto (pairs stay lists)
    ["00 * * * *", "advanced"], // hourly writes "0", not "00"
    ["05 * * * *", "advanced"], // ditto
    ["0-59/15 * * * *", "advanced"], // interval start 0 writes "*/15"
    ["07-59/15 * * * *", "advanced"], // "07" builds back as "7"
    ["00 */6 * * *", "advanced"], // the hour interval's minute would normalise
    ["0 */6 * * *", "interval"], // …and this one rebuilds exactly
    ["15 3 * * 0", "weekly"], // Sunday as 0
    ["15 3 * * 7", "advanced"], // Sunday as 7 parses to 0, so a mode would normalise it
    ["0 3 * * 1-5 sun-mixed", "advanced"], // invalid → advanced with the error
  ] as [string, string][])("%s → %s", (expr, mode) => {
    expect(readWhen(expr).mode).toBe(mode);
  });

  it("*/1 reads as interval (start 0, every 1) and rebuilds exactly", () => {
    // …and indeed: stepField reads "*/1" as start 0 / every 1, which builds "*/1".
    expect(readWhen("*/1 * * * *")).toMatchObject({ mode: "interval", every: 1, start: 0 });
    expect(roundTrip("*/1 * * * *")).toBe("*/1 * * * *");
  });

  it("an invalid schedule reports the parse error", () => {
    expect(readWhen("99 * * * *")).toMatchObject({ mode: "advanced", invalid: expect.stringContaining("minute") });
  });
});

describe("property: the fleet corpus round-trips byte for byte", () => {
  const corpus = fs
    .readFileSync(path.join(__dirname, "..", "fixtures", "schedule-corpus.txt"), "utf8")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

  it("has the 121 schedules the runbook recorded", () => {
    expect(corpus.length).toBe(121);
  });

  it("parse → mode → build gives the identical string for every schedule", () => {
    const broken = corpus.filter((expr) => roundTrip(expr) !== expr);
    expect(broken).toEqual([]);
  });

  it("picks the simple modes where it may (and Advanced elsewhere)", () => {
    const modes = new Map<string, number>();
    for (const expr of corpus) {
      const m = readWhen(expr).mode;
      modes.set(m, (modes.get(m) ?? 0) + 1);
    }
    // the corpus shapes the modes exist for: intervals, fixed times, weekdays, day-of-month
    expect((modes.get("interval") ?? 0)).toBeGreaterThan(0);
    expect((modes.get("daily") ?? 0)).toBeGreaterThan(0);
    expect((modes.get("weekly") ?? 0)).toBeGreaterThan(0);
    expect((modes.get("monthly") ?? 0)).toBeGreaterThan(0);
    expect((modes.get("advanced") ?? 0)).toBeGreaterThan(0);
    expect([...modes.values()].reduce((a, b) => a + b, 0)).toBe(121);
  });
});

describe("quietMinute", () => {
  it("suggests an offset no other job uses", () => {
    // the fleet's 0,5,…,55 grid leaves minute 1 free (1-59/5 never fires on it)
    expect(quietMinute([0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55], 5)).toBe(1);
    // against the fleet's 1-56/5 grid, the next free offset is 2 (like 2-57/5)
    expect(quietMinute([1, 6, 11, 16, 21, 26, 31, 36, 41, 46, 51, 56], 5)).toBe(2);
    expect(quietMinute([], 15)).toBe(1);
    // every minute taken (every=1): nothing is quiet
    expect(quietMinute([0], 1)).toBeNull();
  });
});
