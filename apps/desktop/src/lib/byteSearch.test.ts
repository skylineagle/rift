import { expect, test } from "bun:test";

import { containsHexDigits, containsPrintableText } from "@/lib/byteSearch";
import { hexString, printableAscii } from "@/lib/format";

const bytes = Uint8Array.of(0x48, 0x69, 0x00, 0x7f, 0xab, 0x2e);

test("byte search agrees with searching the rendered hex and ascii text", () => {
  const ascii = printableAscii(bytes).toLowerCase();
  const hex = hexString(bytes).replaceAll(" ", "").toLowerCase();
  for (const query of ["hi", "i.", "..", "hi..", ".", "x", "hix"]) {
    expect(containsPrintableText(bytes, query)).toBe(ascii.includes(query));
  }
  for (const digits of ["4869", "869", "007fab", "f", "fab2e", "2e0", "abc"]) {
    expect(containsHexDigits(bytes, digits)).toBe(hex.includes(digits));
  }
});
