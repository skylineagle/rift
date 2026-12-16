const PERIOD = 46;

const lowerPrintable = (byte: number) => {
  if (byte < 32 || byte >= 127) return PERIOD;
  return byte >= 65 && byte <= 90 ? byte + 32 : byte;
};

const nibbleAt = (bytes: Uint8Array, index: number) =>
  index % 2 === 0 ? bytes[index >> 1] >> 4 : bytes[index >> 1] & 15;

const containsSequence = (length: number, needle: number[], valueAt: (index: number) => number) => {
  const last = length - needle.length;
  for (let start = 0; start <= last; start++) {
    let offset = 0;
    while (offset < needle.length && valueAt(start + offset) === needle[offset]) offset++;
    if (offset === needle.length) return true;
  }
  return false;
};

export const containsPrintableText = (bytes: Uint8Array, lowerQuery: string) =>
  containsSequence(bytes.length, Array.from(lowerQuery, (char) => char.charCodeAt(0)), (index) =>
    lowerPrintable(bytes[index]),
  );

export const containsHexDigits = (bytes: Uint8Array, digits: string) =>
  containsSequence(bytes.length * 2, Array.from(digits, (digit) => parseInt(digit, 16)), (index) =>
    nibbleAt(bytes, index),
  );
