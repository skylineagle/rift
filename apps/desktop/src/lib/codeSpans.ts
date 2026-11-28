export type TextSegment = { text: string; code: boolean };

const CODE_SPAN = /`([^`]+)`/g;

export const splitCodeSpans = (message: string): TextSegment[] => {
  const segments: TextSegment[] = [];
  let cursor = 0;
  for (const match of message.matchAll(CODE_SPAN)) {
    if (match.index > cursor) segments.push({ text: message.slice(cursor, match.index), code: false });
    segments.push({ text: match[1], code: true });
    cursor = match.index + match[0].length;
  }
  if (cursor < message.length) segments.push({ text: message.slice(cursor), code: false });
  return segments;
};
