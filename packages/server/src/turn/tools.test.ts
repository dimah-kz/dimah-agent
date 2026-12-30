import { jsonSchema } from "ai";
import { describe, expect, it } from "vitest";
import { filterTools, wrapPrepareStep } from "./tools";

const schema = jsonSchema({ type: "object", properties: {} });

describe("filterTools", () => {
  it("fails closed if a JavaScript policy omits the allow-list", () => {
    expect(() =>
      // @ts-expect-error Untyped callers must not inherit unrestricted SDK access.
      filterTools({ write: { inputSchema: schema } }, undefined),
    ).toThrow(/allow-list/);
  });

  it("drops tools the allow-list does not name", () => {
    const tools = filterTools(
      {
        search_code: { description: "search", inputSchema: schema },
        create_issue: { description: "create", inputSchema: schema },
      },
      ["search_code"],
    );
    expect(Object.keys(tools)).toEqual(["search_code"]);
  });
});

describe("wrapPrepareStep", () => {
  it.each([
    [100, 250, 100],
    [100, 45, 45],
    [100, undefined, 100],
    [undefined, 250, 250],
    [100, Number.NaN, 100],
  ] as const)(
    "enforces ceiling %s for a step requesting %s",
    async (ceiling, requested, expected) => {
      const prepare = wrapPrepareStep(
        [],
        () => ({ maxOutputTokens: requested }),
        ceiling,
      );
      const step = await prepare({} as never);
      expect(step?.maxOutputTokens).toBe(expected);
    },
  );

  it("does not force a tool outside the effective allow-list", async () => {
    const prepareStep = wrapPrepareStep(["search_code"], () => ({
      toolChoice: { type: "tool", toolName: "create_issue" },
    }));
    expect(await prepareStep({} as never)).toEqual({
      activeTools: ["search_code"],
      toolChoice: "none",
    });
  });

  it("clears a required choice when every tool is exhausted", async () => {
    const prepare = wrapPrepareStep(
      ["search"],
      () => ({ toolChoice: "required" }),
      undefined,
      () => false,
    );
    expect(await prepare({} as never)).toEqual({
      activeTools: [],
      toolChoice: "none",
    });
  });

  it("removes a tool prepareStep tried to turn back on", async () => {
    const prepareStep = wrapPrepareStep(["search_code"], () => ({
      activeTools: ["search_code", "create_issue"],
    }));
    const next = await prepareStep({
      activeTools: ["search_code"],
    } as never);
    expect(next?.activeTools).toEqual(["search_code"]);
  });
});
