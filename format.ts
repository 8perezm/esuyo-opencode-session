export function fmt(n: number): string {
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1).replace(/\.0$/, "") + "M";
  if (n >= 1_000) return (n / 1_000).toFixed(1).replace(/\.0$/, "") + "K";
  return String(Math.trunc(n));
}

export function fmtCost(c: number): string {
  if (c > 0 && c < 0.01) return "<$0.01";
  return "$" + c.toFixed(2);
}

export function fmtDuration(ms: number): string {
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return seconds + "s";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return minutes + "m";
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return hours + "h" + String(minutes % 60).padStart(2, "0");
  return Math.floor(hours / 24) + "d" + String(hours % 24).padStart(2, "0") + "h";
}

export function fmtRate(percent: number): string {
  return percent.toFixed(1) + "%";
}

/** Proportional `#`/`-` bar. ASCII on purpose: the Block Elements glyphs (`█`/`░`)
 *  wrap and merge into slabs in some fonts (seen live 2026-12-21), while `#`/`-`
 *  are single-width everywhere. A non-zero fraction always shows at least one
 *  filled cell so a small-but-present share does not read as zero. */
export function bar(fraction: number, width = 8): string {
  const clamped = Number.isFinite(fraction) ? Math.min(1, Math.max(0, fraction)) : 0;
  if (width <= 0) return "";
  const filled = clamped > 0 ? Math.max(1, Math.round(clamped * width)) : 0;
  return "#".repeat(Math.min(filled, width)) + "-".repeat(width - Math.min(filled, width));
}

export function clip(value: string, max: number): string {
  return value.length <= max ? value : value.slice(0, Math.max(0, max - 1)) + "…";
}

/** Clip the middle, keeping head and tail — for labels whose distinguishing part is at
 *  the end (subagent titles ending in a batch number). */
export function clipMiddle(value: string, max: number): string {
  if (value.length <= max || max <= 0) return value.length <= max ? value : "";
  const tail = Math.floor(max / 4);
  const head = max - 1 - tail;
  return value.slice(0, head) + "…" + (tail > 0 ? value.slice(-tail) : "");
}

/** Word-wrap to `width` columns; a single word longer than `width` is hard-chunked. */
export function wrapText(value: string, width: number): string[] {
  if (width <= 0) return [value];
  const lines: string[] = [];
  let current = "";
  for (const word of value.split(/\s+/).filter(Boolean)) {
    if (word.length > width) {
      if (current !== "") lines.push(current);
      for (let i = 0; i < word.length; i += width) lines.push(word.slice(i, i + width));
      current = "";
    } else if (current === "") {
      current = word;
    } else if (current.length + 1 + word.length <= width) {
      current += " " + word;
    } else {
      lines.push(current);
      current = word;
    }
  }
  if (current !== "") lines.push(current);
  return lines.length > 0 ? lines : [""];
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "object" && error !== null && "message" in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === "string") return message;
  }
  return "Failed to load session usage";
}
