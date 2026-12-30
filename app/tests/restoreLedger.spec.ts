import { describe, expect, it } from "vitest";
import * as data from "../pages/ledger/data";
import { restoreLedger } from "../pages/ledger/utils/restoreLedger";
import type { LedgerStatePayload } from "../ts-rest/contract";

const blank: LedgerStatePayload = {
  income: {}, joint: [], ashtonP: [], mariaP: [], assets: [], debts: [], ious: [], bizCosts: [],
  bizRevenue: 0, splitMode: "net", tax: {}, scenarios: [], pensions: [], profile: data.PROFILE,
};
const profile = { birthYears: { ashton: 1901, partner: 1902 }, netWorthHistory: [{ m: "Jan", v: 1 }] };
const file = { ...blank, bizRevenue: 10, assets: [{ id: "old" }], profile };

describe("restoreLedger", () => {
  it("fills an empty ledger with everything", () => {
    const result = restoreLedger(JSON.stringify(file), blank);
    expect(result).toMatchObject({ ok: true, what: "everything", state: { bizRevenue: 10, profile } });
  });

  it("never replaces figures that are already saved", () => {
    const current = { ...blank, assets: [{ id: "new" }], bizRevenue: 20 };
    const result = restoreLedger(JSON.stringify(file), current);
    expect(result).toMatchObject({ ok: true, what: "profile", state: { bizRevenue: 20, assets: [{ id: "new" }], profile } });
  });

  it.each(["", "[]", "{}", "null", '{"assets":[]}'])("refuses %j", text => {
    expect(restoreLedger(text, blank).ok).toBe(false);
  });
});

describe("the public starting values", () => {
  it("hold no figures of the household", () => {
    expect(data.INCOME.ashton.total + data.INCOME.partner.total).toBe(0);
    expect(data.PROFILE.netWorthHistory).toEqual([]);
    expect(data.SCENARIOS.flatMap(s => [...s.joint, ...s.ashtonP, ...s.mariaP, ...s.bizCosts])).toEqual([]);
  });
});
