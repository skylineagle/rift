import { splitCodeSpans } from "@/lib/codeSpans";

const TOAST_TEXT_SELECTOR = ".tst-viewport .tst-title, .tst-viewport .tst-desc";
const CODE_CLASS_NAME = "rounded bg-muted px-1 py-px font-mono text-[0.9em] text-foreground";

const codeNode = (text: string) => {
  const element = document.createElement("code");
  element.className = CODE_CLASS_NAME;
  element.textContent = text;
  return element;
};

const formatTextNode = (node: Text) => {
  const segments = splitCodeSpans(node.data);
  if (!segments.some((segment) => segment.code)) return;
  node.replaceWith(
    ...segments.map((segment) => (segment.code ? codeNode(segment.text) : document.createTextNode(segment.text))),
  );
};

const formatToastText = (element: Element) => {
  for (const child of Array.from(element.childNodes)) {
    if (child instanceof Text && child.data.includes("`")) formatTextNode(child);
  }
};

export const formatToastCode = () =>
  document.querySelectorAll(TOAST_TEXT_SELECTOR).forEach(formatToastText);

export const observeToastCode = () => {
  const observer = new MutationObserver(formatToastCode);
  observer.observe(document.body, { childList: true, characterData: true, subtree: true });
  return () => observer.disconnect();
};
