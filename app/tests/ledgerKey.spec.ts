import { beforeEach, describe, expect, it, vi } from "vitest";

const { send } = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock("@aws-sdk/client-dynamodb", () => ({
  DynamoDBClient: class { send = send; },
  GetItemCommand: class { constructor(public input: unknown) {} },
  PutItemCommand: class { constructor(public input: unknown) {} },
}));

const KEY = "k".repeat(40);
const STATE = {
  income: {}, joint: [], ashtonP: [], mariaP: [], assets: [], debts: [], ious: [], bizCosts: [],
  bizRevenue: 1, splitMode: "net", tax: {}, scenarios: [], profile: { birthYears: {}, netWorthHistory: [] },
};

async function call(method: "GET" | "PUT", authorization?: string, key = KEY, query = "") {
  vi.resetModules();
  vi.stubEnv("LEDGER_TABLE_NAME", "ledger");
  vi.stubEnv("LEDGER_KEY", key);
  const { tsRestHandler } = await import("../server/ts-rest-handler");
  const request = new Request(`https://www.ashtonspina.com/api/ledger/state${query}`, {
    method,
    headers: { "content-type": "application/json", ...(authorization ? { authorization } : {}) },
    body: method === "PUT" ? JSON.stringify(STATE) : undefined,
  });
  return (await tsRestHandler()(request, {} as never, {} as never)) as Response;
}

describe("ledger key", () => {
  beforeEach(() => send.mockReset().mockResolvedValue({}));

  it.each(["GET", "PUT"] as const)("refuses %s without the right key and never touches the table", async method => {
    for (const header of [undefined, "Bearer wrong", `Basic ${KEY}`, `Bearer ${KEY}x`, "Bearer "]) {
      expect((await call(method, header)).status).toBe(401);
    }
    expect((await call(method, undefined, KEY, "?userId=ashton")).status).toBe(401);
    expect(send).not.toHaveBeenCalled();
  });

  it("stays closed when the server has no key or a short one", async () => {
    for (const key of ["", "short"]) expect((await call("GET", `Bearer ${key}`, key)).status).toBe(401);
  });

  it("opens with the key and always uses the one ledger, whatever the address asks for", async () => {
    expect((await call("GET", `Bearer ${KEY}`, KEY, "?userId=someone")).status).toBe(200);
    expect((await call("PUT", `Bearer ${KEY}`)).status).toBe(200);
    expect(JSON.stringify(send.mock.calls)).not.toContain("someone");
    expect(send.mock.calls[0][0].input.Key.userId).toEqual({ S: "ashton" });
    expect(send.mock.calls[1][0].input.Item.state.M.profile).toBeDefined();
  });
});
