import { expect, test } from "bun:test";

import { splitCodeSpans } from "@/lib/codeSpans";

test("backtick spans become code segments and the rest stays plain", () => {
  expect(splitCodeSpans("connection `a2` not found")).toEqual([
    { text: "connection ", code: false },
    { text: "a2", code: true },
    { text: " not found", code: false },
  ]);
  expect(splitCodeSpans("no code")).toEqual([{ text: "no code", code: false }]);
  expect(splitCodeSpans("dangling ` tick")).toEqual([{ text: "dangling ` tick", code: false }]);
});
