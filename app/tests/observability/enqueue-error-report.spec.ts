import { beforeEach, describe, expect, it, vi } from "vitest";

const hoisted = vi.hoisted(() => ({ send: vi.fn(), processMock: vi.fn(async () => ({ status: "processed", alerts: [] })) }));
vi.mock("@aws-sdk/client-sqs", () => ({
  SQSClient: class {
    send = hoisted.send;
  },
  GetQueueUrlCommand: class {
    constructor(public input: unknown) {}
  },
  SendMessageCommand: class {
    constructor(public input: unknown) {}
  },
}));
vi.mock("../../server/errors/process-error-report", () => ({ processErrorReport: hoisted.processMock }));

import { enqueueErrorReport, resetEnqueueStateForTests } from "../../server/errors/enqueue-error-report";
import { makeReport } from "./helpers";

beforeEach(() => {
  resetEnqueueStateForTests();
  hoisted.send.mockReset();
  hoisted.processMock.mockClear();
  delete process.env.OBSERVABILITY_PREFIX;
});

describe("enqueueErrorReport", () => {
  it("processes inline in local dev (no OBSERVABILITY_PREFIX)", async () => {
    expect(await enqueueErrorReport(makeReport())).toBe("processed-inline");
    expect(hoisted.processMock).toHaveBeenCalledTimes(1);
    expect(hoisted.send).not.toHaveBeenCalled();
  });

  it("looks the queue up by name from OBSERVABILITY_PREFIX, caches the URL and sends the report", async () => {
    process.env.OBSERVABILITY_PREFIX = "ashtonspina";
    hoisted.send.mockImplementation(async (cmd: { input: Record<string, unknown> }) => ("QueueName" in cmd.input ? { QueueUrl: "https://sqs/q" } : {}));
    expect(await enqueueErrorReport(makeReport({ message: "one" }))).toBe("queued");
    expect(await enqueueErrorReport(makeReport({ message: "two" }))).toBe("queued");
    const lookups = hoisted.send.mock.calls.filter(([c]) => "QueueName" in c.input);
    const sends = hoisted.send.mock.calls.filter(([c]) => "MessageBody" in c.input);
    expect(lookups).toHaveLength(1);
    expect(lookups[0]![0].input).toEqual({ QueueName: "ashtonspina-ClientErrors" });
    expect(sends).toHaveLength(2);
    expect(sends[0]![0].input.QueueUrl).toBe("https://sqs/q");
    expect(JSON.parse(sends[0]![0].input.MessageBody).message).toBe("one");
    expect(hoisted.processMock).not.toHaveBeenCalled();
  });

  it("never throws and never falls back to writing DynamoDB when SQS fails", async () => {
    process.env.OBSERVABILITY_PREFIX = "ashtonspina";
    vi.spyOn(console, "error").mockImplementation(() => {});
    hoisted.send.mockRejectedValue(new Error("sqs down"));
    expect(await enqueueErrorReport(makeReport())).toBe("failed");
    expect(hoisted.processMock).not.toHaveBeenCalled();
  });

  it("stops trying after an access denied (a Lambda without the grant)", async () => {
    process.env.OBSERVABILITY_PREFIX = "ashtonspina";
    vi.spyOn(console, "error").mockImplementation(() => {});
    hoisted.send.mockRejectedValue(Object.assign(new Error("denied"), { name: "AccessDenied" }));
    await enqueueErrorReport(makeReport());
    hoisted.send.mockClear();
    expect(await enqueueErrorReport(makeReport())).toBe("failed");
    expect(hoisted.send).not.toHaveBeenCalled();
  });
});
