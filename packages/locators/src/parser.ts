import { CanonicalRoleSchema } from "@taskwright/protocol";
import type { ParsedSelector, SelectorSegment } from "@taskwright/protocol";

export class SelectorParseError extends Error {
  constructor(
    public readonly raw: string,
    message: string,
  ) {
    super(`Invalid selector "${raw}": ${message}`);
    this.name = "SelectorParseError";
  }
}

/**
 * Splits a chained selector by `>>` while respecting single and double quotes.
 */
function splitSegments(raw: string): string[] {
  const parts: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;

  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === undefined) {
      break;
    }

    if (quote !== null) {
      if (ch === "\\" && i + 1 < raw.length) {
        current += ch + (raw[i + 1] ?? "");
        i++;
        continue;
      }
      if (ch === quote) {
        quote = null;
      }
      current += ch;
      continue;
    }

    if (ch === "'" || ch === '"') {
      quote = ch;
      current += ch;
      continue;
    }

    if (ch === ">" && raw[i + 1] === ">") {
      parts.push(current.trim());
      current = "";
      i++;
      continue;
    }

    current += ch;
  }

  if (quote !== null) {
    throw new SelectorParseError(raw, `Unterminated ${quote} string`);
  }

  parts.push(current.trim());
  return parts;
}

function unquote(value: string, raw: string): string {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new SelectorParseError(raw, "Empty attribute value");
  }
  const first = trimmed[0];
  const last = trimmed[trimmed.length - 1];
  if ((first === "'" && last === "'") || (first === '"' && last === '"')) {
    return trimmed.slice(1, -1).replace(/\\(['"\\])/g, "$1");
  }
  return trimmed;
}

function parseNonNegativeInt(value: string, raw: string, label: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) {
    throw new SelectorParseError(raw, `${label} must be a non-negative integer, got "${value}"`);
  }
  return n;
}

function applyAttribute(
  segment: SelectorSegment,
  key: string,
  operator: "=" | "~=",
  rawValue: string,
  rawSelector: string,
): void {
  const value = unquote(rawValue, rawSelector);

  switch (key) {
    case "role": {
      const parsedRole = CanonicalRoleSchema.safeParse(value);
      if (!parsedRole.success) {
        throw new SelectorParseError(rawSelector, `Unknown role "${value}"`);
      }
      segment.role = parsedRole.data;
      return;
    }
    case "name": {
      segment.name = value;
      segment.nameExact = operator === "=";
      return;
    }
    case "text": {
      segment.text = value;
      segment.textExact = operator === "=";
      return;
    }
    case "id":
    case "automationId": {
      segment.automationId = value;
      return;
    }
    case "nth": {
      segment.nth = parseNonNegativeInt(value, rawSelector, "nth");
      return;
    }
    case "exact": {
      if (value !== "true" && value !== "false") {
        throw new SelectorParseError(rawSelector, `exact must be "true" or "false", got "${value}"`);
      }
      const isExact = value === "true";
      if (segment.name !== undefined) {
        segment.nameExact = isExact;
      }
      if (segment.text !== undefined) {
        segment.textExact = isExact;
      }
      return;
    }
    default:
      throw new SelectorParseError(rawSelector, `Unsupported selector attribute "${key}"`);
  }
}

function parseBracketAttributes(bracketSource: string, segment: SelectorSegment, rawSelector: string): void {
  let i = 0;
  const len = bracketSource.length;

  while (i < len) {
    while (i < len && /\s/.test(bracketSource[i] ?? "")) {
      i++;
    }
    if (i >= len) {
      break;
    }
    if (bracketSource[i] !== "[") {
      throw new SelectorParseError(rawSelector, `Unexpected token "${bracketSource.slice(i)}"`);
    }
    i++; // consume '['

    let content = "";
    let quote: "'" | '"' | null = null;
    let closed = false;

    while (i < len) {
      const ch = bracketSource[i];
      if (ch === undefined) {
        break;
      }
      if (quote !== null) {
        if (ch === "\\" && i + 1 < len) {
          content += ch + (bracketSource[i + 1] ?? "");
          i += 2;
          continue;
        }
        if (ch === quote) {
          quote = null;
        }
        content += ch;
        i++;
        continue;
      }
      if (ch === "'" || ch === '"') {
        quote = ch;
        content += ch;
        i++;
        continue;
      }
      if (ch === "]") {
        closed = true;
        i++;
        break;
      }
      content += ch;
      i++;
    }

    if (!closed) {
      throw new SelectorParseError(rawSelector, "Unclosed '[' attribute");
    }

    const match = /^\s*([A-Za-z][A-Za-z0-9_-]*)\s*(~=|=)\s*(.+?)\s*$/.exec(content);
    if (!match) {
      throw new SelectorParseError(rawSelector, `Malformed attribute "[${content}]"`);
    }

    const [, key, op, val] = match;
    if (!key || (op !== "=" && op !== "~=") || !val) {
      throw new SelectorParseError(rawSelector, `Malformed attribute "[${content}]"`);
    }

    applyAttribute(segment, key, op, val, rawSelector);
  }
}

function parseSegment(rawPart: string, rawSelector: string): SelectorSegment {
  if (!rawPart) {
    throw new SelectorParseError(rawSelector, "Empty selector segment");
  }

  const segment: SelectorSegment = {};

  // Find first '[' outside quotes to separate leading key=value from [attr=val] modifiers.
  let bracketIdx = -1;
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < rawPart.length; i++) {
    const ch = rawPart[i];
    if (quote !== null) {
      if (ch === "\\" && i + 1 < rawPart.length) {
        i++;
        continue;
      }
      if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (ch === "[") {
      bracketIdx = i;
      break;
    }
  }

  const head = (bracketIdx === -1 ? rawPart : rawPart.slice(0, bracketIdx)).trim();
  const tail = bracketIdx === -1 ? "" : rawPart.slice(bracketIdx).trim();

  if (head.length > 0) {
    const headMatch = /^([A-Za-z][A-Za-z0-9_-]*)\s*(~=|=)\s*(.+)$/.exec(head);
    if (!headMatch) {
      throw new SelectorParseError(rawSelector, `Expected key=value in segment "${rawPart}"`);
    }
    const [, key, op, val] = headMatch;
    if (!key || (op !== "=" && op !== "~=") || !val) {
      throw new SelectorParseError(rawSelector, `Malformed segment "${rawPart}"`);
    }
    applyAttribute(segment, key, op, val, rawSelector);
  }

  if (tail.length > 0) {
    parseBracketAttributes(tail, segment, rawSelector);
  }

  if (
    segment.role === undefined &&
    segment.name === undefined &&
    segment.text === undefined &&
    segment.automationId === undefined &&
    segment.nth === undefined
  ) {
    throw new SelectorParseError(rawSelector, `Segment "${rawPart}" has no matching criteria`);
  }

  return segment;
}

/**
 * Parses a Playwright-style chained locator string into a `ParsedSelector`.
 *
 * Examples:
 * - `role=button[name='Post']`
 * - `role=dialog[name='Confirm'] >> role=button[name='OK']`
 * - `role=table >> role=row[nth=1] >> text~='Total'`
 */
export function parseSelector(raw: string): ParsedSelector {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new SelectorParseError(raw, "Selector cannot be empty");
  }

  const parts = splitSegments(trimmed);
  const segments = parts.map((part) => parseSegment(part, raw));

  return {
    raw: trimmed,
    segments,
  };
}
