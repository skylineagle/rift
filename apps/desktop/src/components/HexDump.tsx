import { memo, type FC } from "react";

import { formatInteger, hexDumpLines } from "@/lib/format";

export type HexDumpProps = { bytes: Uint8Array };

export const DUMP_LINE_HEIGHT = 18;
export const DUMP_PADDING = 16;

export const DUMP_BYTE_LIMIT = 64 * 1024;

export const dumpHeight = (byteCount: number) => {
  const truncationLines = byteCount > DUMP_BYTE_LIMIT ? 1 : 0;
  const lines = Math.ceil(Math.min(byteCount, DUMP_BYTE_LIMIT) / 16) + truncationLines;
  return lines * DUMP_LINE_HEIGHT + DUMP_PADDING;
};

const Dump: FC<HexDumpProps> = ({ bytes }) => (
  <pre
    data-selectable
    style={{ height: dumpHeight(bytes.length) }}
    className="m-0 overflow-x-auto border-y border-line bg-surface-2 py-[7px] pr-3.5 pl-[132px] font-mono text-[11.5px] leading-[18px] whitespace-pre text-fg-2"
  >
    {hexDumpLines(bytes.subarray(0, DUMP_BYTE_LIMIT)).map((line) => (
      <div key={line.offset}>
        <span className="text-fg-3">{line.offset}</span>
        {"  "}
        {line.hex}
        {"  "}
        <span className="text-fg-3">|</span>
        {line.ascii}
        <span className="text-fg-3">|</span>
      </div>
    ))}
    {bytes.length > DUMP_BYTE_LIMIT && (
      <div className="text-fg-3">
        {formatInteger(bytes.length - DUMP_BYTE_LIMIT)} more bytes not shown, export the log to see them
      </div>
    )}
  </pre>
);

export const HexDump = memo(Dump);
