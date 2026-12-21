import type { Context } from "@opencode/plugin/tui/context";
import { TextAttributes, type RGBA } from "opentui:runtime-module:%40opentui%2Fcore";
import { For, Show, createSignal, onCleanup, onMount } from "opentui:runtime-module:solid-js";
import { h } from "./jsx";
import { bar, clip, clipMiddle, fmt, fmtCost, fmtDuration, fmtRate, wrapText } from "./format";
import type { UsageState } from "./tui";

export function UsageRow(props: { label: string; value: string; labelColor: RGBA; valueColor: RGBA }) {
  return h("box", {
    flexDirection: "row",
    justifyContent: "space-between",
    children: [
      h("text", { fg: () => props.labelColor, children: () => props.label }),
      h("text", { fg: () => props.valueColor, children: () => props.value }),
    ],
  });
}

function SectionHeader(props: { title: string; fg: RGBA }) {
  return h("text", {
    fg: () => props.fg,
    attributes: TextAttributes.BOLD,
    children: () => props.title,
  });
}

const SPLIT_LIMIT = 8;
/** Split labels are clipped so `"  " + label` still fits inside the page's label column. */
const PAGE_LABEL_WIDTH = 27;
const PAGE_LABEL_COLUMN = 30;
/** Proportional bar column between label and value (8 cells of bar + 1 gap). */
const PAGE_BAR_COLUMN = 9;
const PAGE_BAR_WIDTH = PAGE_BAR_COLUMN - 1;
const PAGE_VALUE_COLUMN = 39;
const PAGE_CONTENT_WIDTH = PAGE_LABEL_COLUMN + PAGE_BAR_COLUMN + PAGE_VALUE_COLUMN;
/** Values are clipped to the value column so a long provider error cannot push the row wider. */
const PAGE_VALUE_WIDTH = PAGE_VALUE_COLUMN - 1;
/** Agent names on the `→ slowest` row are short; the full split below carries the real names. */
const MAX_AGENT_SUFFIX = 12;
/** The fork source id in the header is a reference, not something to read out in full. */
const MAX_FORK_ID = 20;

type SplitEntry = {
  label: string;
  value: string;
  fraction?: number;
  valueColor?: RGBA;
  onClick?: () => void;
};

/** Page row: label column, proportional bar, then the value right-aligned in its own column.
 *  Right alignment keeps the numbers comparable down the page; the fixed columns keep the
 *  label, bar and value close enough to read across. Rows without a fraction leave the bar
 *  column blank so values stay aligned. */
function PageRow(props: {
  label: string;
  value: string;
  labelColor: RGBA;
  valueColor: RGBA;
  fraction?: number;
  onClick?: () => void;
}) {
  return h("box", {
    flexDirection: "row",
    onMouseDown: () => props.onClick?.(),
    children: [
      h("box", {
        width: PAGE_LABEL_COLUMN,
        flexShrink: 0,
        children: h("text", { fg: () => props.labelColor, children: () => props.label }),
      }),
      h("box", {
        width: PAGE_BAR_COLUMN,
        flexShrink: 0,
        children: h("text", {
          fg: () => props.labelColor,
          children: () => (props.fraction === undefined ? "" : bar(props.fraction, PAGE_BAR_WIDTH)),
        }),
      }),
      h("box", {
        flexDirection: "row",
        width: PAGE_VALUE_COLUMN,
        flexShrink: 0,
        justifyContent: "flex-end",
        children: h("text", { fg: () => props.valueColor, children: () => props.value }),
      }),
    ],
  });
}

function SplitRows(props: {
  entries: SplitEntry[];
  labelColor: RGBA;
  valueColor: RGBA;
}) {
  const [expanded, setExpanded] = createSignal(false);
  return [
    h(For, {
        get each() {
          return expanded() ? props.entries : props.entries.slice(0, SPLIT_LIMIT);
        },
        children: (entry: SplitEntry) =>
          h(PageRow, {
            get label() {
              return "  " + entry.label;
            },
            get value() {
              return entry.value;
            },
            get labelColor() {
              return props.labelColor;
            },
            get valueColor() {
              return entry.valueColor ?? props.valueColor;
            },
            get fraction() {
              return entry.fraction;
            },
            get onClick() {
              return entry.onClick;
            },
          }),
      }),
      h(Show, {
        get when() {
          return props.entries.length > SPLIT_LIMIT;
        },
        children: (_show: unknown) => h("text", {
          fg: () => props.labelColor,
          onMouseDown: () => setExpanded(!expanded()),
          children: () =>
            expanded()
              ? "  − show less"
              : "  +" + (props.entries.length - SPLIT_LIMIT) + " more",
        }),
      }),
    ];
}

/** Label on its own line, value word-wrapped beneath it — for prose rows (last error,
 *  retries) where clipping mid-word loses the point of the row. */
function WrappedRow(props: { label: string; value: string; labelColor: RGBA; valueColor: RGBA }) {
  return h("box", {
    flexDirection: "column",
    width: PAGE_CONTENT_WIDTH,
    children: [
      h("text", { fg: () => props.labelColor, children: () => props.label }),
      h("box", {
        paddingLeft: 2,
        width: PAGE_CONTENT_WIDTH,
        flexDirection: "column",
        children: h(For, {
          get each() {
            return wrapText(props.value, PAGE_CONTENT_WIDTH - 2);
          },
          children: (line: string) =>
            h("text", { fg: () => props.valueColor, children: () => line }),
        }),
      }),
    ],
  });
}

export function DetailsPage(props: {
  context: Context;
  state: () => UsageState;
  sessionID: string;
  onBack: () => void;
  onActive: (open: boolean) => void;
}) {
  const theme = props.context.theme;

  onMount(() => {
    props.onActive(true);
    onCleanup(() => props.onActive(false));
  });

  const usage = () => props.state();
  const d = () => usage().details;
  const totalTokens = () =>
    usage().input + usage().output + usage().reasoning + usage().cacheRead + usage().cacheWrite;
  const cacheHitRate = () => {
    const prompt = usage().input + usage().cacheRead + usage().cacheWrite;
    if (prompt === 0) return "—";
    return fmtRate((usage().cacheRead / prompt) * 100);
  };
  const costLabel = () =>
    usage().costMode === "estimated" ? "$ est. cost" : usage().costMode === "mixed" ? "$ cost incl. est." : "$ cost";
  const issues = () =>
    [
      d().truncated > 0 ? d().truncated + " truncated" : "",
      d().errored > 0 ? d().errored + " errored" : "",
      d().retried > 0 ? d().retried + " retried" : "",
    ]
      .filter(Boolean)
      .join(" · ");
  const identity = () => {
    const fork = d().forkedFrom !== "" ? "fork of " + clip(d().forkedFrom, MAX_FORK_ID) : "";
    const facts = [fork, d().rootOutcome].filter(Boolean);
    if (d().directory === "") return facts.join(" · ");
    // The directory is the part that can give way: the fork reference and the outcome are short,
    // and they are the reason the line exists.
    const room = PAGE_CONTENT_WIDTH - facts.reduce((sum, fact) => sum + fact.length + 3, 0);
    return (room >= 8 ? [clip(d().directory, room), ...facts] : facts).join(" · ");
  };
  const retries = () =>
    [d().maxRetryAttempt > 1 ? d().maxRetryAttempt + "× max" : "", d().lastRetryError]
      .filter(Boolean)
      .join(" · ");
  const openSubagent = (sessionID: string) => {
    try {
      props.context.ui.router.navigate({ type: "session", sessionID });
    } catch {
      // A child session the host will not route to: stay on the page.
    }
  };
  /** One-line answer to "what did this session cost, and is it healthy?" Segments are
   *  picked in priority order (issues first) and rendered in reading order; a segment
   *  only appears when every earlier segment still fits the page width. */
  const verdictSegments = (): Array<{ text: string; color: RGBA; priority: number; order: number }> => {
    const segments: Array<{ text: string; color: RGBA; priority: number; order: number }> = [];
    if (issues() !== "") {
      segments.push({
        text: "× " + issues(),
        color: d().errored > 0 ? theme.text.feedback.error.base : theme.text.feedback.warning.base,
        priority: 0,
        order: 4,
      });
    }
    if (usage().cost > 0) {
      const suffix =
        usage().costMode === "estimated" ? " est." : usage().costMode === "mixed" ? " incl. est." : "";
      segments.push({ text: fmtCost(usage().cost) + suffix, color: theme.text.base, priority: 1, order: 0 });
    }
    if (d().savings > 0) {
      segments.push({
        text: "saved " + fmtCost(d().savings),
        color: theme.text.feedback.info.base,
        priority: 2,
        order: 1,
      });
    }
    if (d().busyMs > 0 && d().ageMs > 0 && d().busyShare !== null) {
      segments.push({
        text: fmtDuration(d().busyMs) + " busy · " + d().busyShare + "% of " + fmtDuration(d().ageMs),
        color: theme.text.base,
        priority: 3,
        order: 3,
      });
    }
    if (cacheHitRate() !== "—") {
      segments.push({ text: "ø " + cacheHitRate() + " cache", color: theme.text.muted, priority: 4, order: 2 });
    }
    if (d().subagentFailed > 0) {
      segments.push({
        text: d().subagentFailed + " subagents failed (" + fmt(d().subagentFailedTokens) + ")",
        color: theme.text.feedback.warning.base,
        priority: 5,
        order: 5,
      });
    }
    const taken: typeof segments = [];
    let length = 0;
    for (const segment of [...segments].sort((a, b) => a.priority - b.priority)) {
      const next = taken.length === 0 ? segment.text.length : length + 3 + segment.text.length;
      if (next <= PAGE_CONTENT_WIDTH) {
        taken.push(segment);
        length = next;
      }
    }
    return taken.sort((a, b) => a.order - b.order);
  };
  /** Fraction each entry's `measure` is of the largest entry — the split-row bars. */
  const fractions = <T,>(entries: ReadonlyArray<T>, measure: (entry: T) => number): number[] => {
    const max = Math.max(0, ...entries.map(measure));
    return entries.map((entry) => (max > 0 ? measure(entry) / max : 0));
  };
  const family = () =>
    [
      d().subagents + "",
      d().subagentTokens > 0 ? fmt(d().subagentTokens) : "",
      d().familyDepth > 1 ? d().familyDepth + " levels" : "",
    ]
      .filter(Boolean)
      .join(" · ");

  return h("box", {
    flexDirection: "column",
    paddingLeft: 1,
    paddingRight: 1,
    // +3 spare columns inside the scrollbox: when the content outgrows the viewport the
    // scrollbar thumb draws over the viewport's right edge, and without a gutter it eats
    // the last digits of every right-aligned value (seen live 2026-12-21).
    maxWidth: PAGE_CONTENT_WIDTH + 5,
    // Header lives inside the scroll area so it shares the scroll container's
    // hit-testing with the content below; a fixed header above a nested scroll
    // region misresolves clicks once the region arms.
    children: h("scrollbox", {
      flexGrow: 1,
      children: [
        h("box", {
          flexDirection: "row",
          justifyContent: "space-between",
          children: [
            h("text", {
              fg: theme.text.base,
              attributes: TextAttributes.BOLD,
              children: "Session Details",
            }),
            h("text", {
              fg: theme.text.muted,
              children: () => "↻ " + usage().turns + " turn" + (usage().turns === 1 ? "" : "s"),
            }),
          ],
        }),
        h("box", {
          flexDirection: "row",
          justifyContent: "space-between",
          children: [
            h("text", { fg: theme.text.muted, children: clip(props.sessionID, 40) }),
            h("text", {
              fg: theme.text.muted,
              onMouseDown: () => props.onBack(),
              children: "esc back",
            }),
          ],
        }),
        h(Show, {
          get when() {
            return identity() !== "";
          },
          children: (_show: unknown) => h("text", {
            fg: theme.text.muted,
            children: () => clip(identity(), PAGE_CONTENT_WIDTH),
          }),
        }),
        h("box", { height: 1, border: ["bottom"], borderColor: theme.border.base }),
        h(Show, {
          get when() {
            return usage().status === "loading";
          },
          children: (_show: unknown) => h("text", { fg: theme.text.muted, children: "Loading…" }),
        }),
        h(Show, {
          get when() {
            return usage().status === "error";
          },
          children: (_show: unknown) => h("text", {
            fg: theme.text.feedback.error.base,
            children: () => usage().error || "Unknown error",
          }),
        }),
        h(Show, {
          get when() {
            return usage().status === "ready";
          },
          children: (_show: unknown) => h("box", {
            gap: 0,
            children: [
              h(Show, {
                get when() {
                  return verdictSegments().length > 0;
                },
                children: (_show: unknown) => [
                  h("box", {
                    flexDirection: "row",
                    width: PAGE_CONTENT_WIDTH,
                    children: h(For, {
                      get each() {
                        return verdictSegments();
                      },
                      children: (
                        segment: { text: string; color: RGBA },
                        index: () => number,
                      ) =>
                        h("box", {
                          flexDirection: "row",
                          children: [
                            h(Show, {
                              get when() {
                                return index() > 0;
                              },
                              children: (_show: unknown) => h("text", {
                                fg: theme.text.muted,
                                children: " · ",
                              }),
                            }),
                            h("text", {
                              get fg() {
                                return segment.color;
                              },
                              children: () => segment.text,
                            }),
                          ],
                        }),
                    }),
                  }),
                  h("box", { height: 1 }),
                ],
              }),
              h(SectionHeader, { title: "Tokens", fg: theme.text.base }),
              h(PageRow, {
                label: "↑ in",
                get value() {
                  return fmt(usage().input);
                },
                get fraction() {
                  return totalTokens() > 0 ? usage().input / totalTokens() : 0;
                },
                labelColor: theme.text.muted,
                valueColor: theme.text.base,
              }),
              h(PageRow, {
                label: "↓ out",
                get value() {
                  return fmt(usage().output);
                },
                get fraction() {
                  return totalTokens() > 0 ? usage().output / totalTokens() : 0;
                },
                labelColor: theme.text.muted,
                valueColor: theme.text.base,
              }),
              h(Show, {
                get when() {
                  return usage().reasoning > 0;
                },
                children: (_show: unknown) => h(PageRow, {
                  label: "✦ think",
                  get value() {
                    return fmt(usage().reasoning);
                  },
                  get fraction() {
                    return totalTokens() > 0 ? usage().reasoning / totalTokens() : 0;
                  },
                  labelColor: theme.text.muted,
                  valueColor: theme.text.base,
                }),
              }),
              h(PageRow, {
                label: "▤ cache read",
                get value() {
                  return fmt(usage().cacheRead);
                },
                get fraction() {
                  return totalTokens() > 0 ? usage().cacheRead / totalTokens() : 0;
                },
                labelColor: theme.text.muted,
                valueColor: theme.text.base,
              }),
              h(Show, {
                get when() {
                  return usage().cacheWrite > 0;
                },
                children: (_show: unknown) => h(PageRow, {
                  label: "▤ cache write",
                  get value() {
                    return fmt(usage().cacheWrite);
                  },
                  get fraction() {
                    return totalTokens() > 0 ? usage().cacheWrite / totalTokens() : 0;
                  },
                  labelColor: theme.text.muted,
                  valueColor: theme.text.base,
                }),
              }),
              h(PageRow, {
                label: "ø cache hit rate",
                get value() {
                  return cacheHitRate();
                },
                get fraction() {
                  const prompt = usage().input + usage().cacheRead + usage().cacheWrite;
                  return prompt > 0 ? usage().cacheRead / prompt : 0;
                },
                labelColor: theme.text.muted,
                valueColor: theme.text.base,
              }),
              h(PageRow, {
                label: "Σ total",
                get value() {
                  return fmt(totalTokens());
                },
                fraction: 1,
                labelColor: theme.text.muted,
                valueColor: theme.text.base,
              }),
              h(Show, {
                get when() {
                  return usage().cost > 0 || d().savings > 0;
                },
                children: (_show: unknown) => [
                  h("box", { height: 1 }),
                  h(SectionHeader, { title: "Cost", fg: theme.text.base }),
                  h(Show, {
                    get when() {
                      return usage().cost > 0;
                    },
                    children: (_show: unknown) => h(PageRow, {
                      get label() {
                        return costLabel();
                      },
                      get value() {
                        return fmtCost(usage().cost);
                      },
                      labelColor: theme.text.muted,
                      valueColor: theme.text.base,
                    }),
                  }),
                  h(Show, {
                    get when() {
                      return d().savings > 0;
                    },
                    children: (_show: unknown) => h(PageRow, {
                      label: "≈ saved",
                      get value() {
                        return fmtCost(d().savings);
                      },
                      labelColor: theme.text.muted,
                      valueColor: theme.text.feedback.info.base,
                    }),
                  }),
                ],
              }),
              h(Show, {
                get when() {
                  return (
                    d().toolCalls > 0 ||
                    d().files > 0 ||
                    d().subagents > 0 ||
                    issues() !== "" ||
                    d().lastError !== "" ||
                    d().retried > 0
                  );
                },
                children: (_show: unknown) => [
                  h("box", { height: 1 }),
                  h(SectionHeader, { title: "Activity", fg: theme.text.base }),
                  h(Show, {
                    get when() {
                      return d().toolCalls > 0;
                    },
                    children: (_show: unknown) => h(PageRow, {
                      label: "▣ tools",
                      get value() {
                        return (
                          d().toolCalls +
                          (d().toolFailed > 0 ? " · " + d().toolFailed + " failed" : "") +
                          (d().toolBusyMs > 0 ? " · " + fmtDuration(d().toolBusyMs) : "")
                        );
                      },
                      labelColor: theme.text.muted,
                      get valueColor() {
                        return d().toolFailed > 0 ? theme.text.feedback.warning.base : theme.text.base;
                      },
                    }),
                  }),
                  h(Show, {
                    get when() {
                      return d().toolSplit.length > 0;
                    },
                    children: (_show: unknown) => h(SplitRows, {
                      get entries() {
                        // Bars by duration when any tool reports time (the interesting axis),
                        // falling back to call count when the server left timestamps out.
                        const byDuration = d().toolSplit.some((tool) => tool.durationMs > 0);
                        const parts = fractions(d().toolSplit, (tool) =>
                          byDuration ? tool.durationMs : tool.calls,
                        );
                        return d().toolSplit.map((tool, index) => ({
                          label: tool.name,
                          value:
                            tool.calls +
                            (tool.failed > 0 ? " · " + tool.failed + " failed" : "") +
                            (tool.durationMs > 0 ? " · " + fmtDuration(tool.durationMs) : ""),
                          fraction: parts[index],
                          valueColor:
                            tool.failed > 0
                              ? theme.text.feedback.warning.base
                              : theme.text.base,
                        }));
                      },
                      labelColor: theme.text.muted,
                      valueColor: theme.text.base,
                    }),
                  }),
                  h(Show, {
                    get when() {
                      return d().files > 0;
                    },
                    children: (_show: unknown) => h(PageRow, {
                      label: "≡ files",
                      get value() {
                        return fmt(d().files);
                      },
                      labelColor: theme.text.muted,
                      valueColor: theme.text.base,
                    }),
                  }),
                  h(Show, {
                    get when() {
                      return d().topFiles.length > 0;
                    },
                    children: (_show: unknown) => h(SplitRows, {
                      get entries() {
                        const parts = fractions(d().topFiles, (entry) => entry.count);
                        return d().topFiles.map((entry, index) => ({
                          label: clip(entry.file.split(/[\\/]/).pop() || entry.file, PAGE_LABEL_WIDTH),
                          value: entry.count + "×",
                          fraction: parts[index],
                        }));
                      },
                      labelColor: theme.text.muted,
                      valueColor: theme.text.base,
                    }),
                  }),
                  h(Show, {
                    get when() {
                      return d().subagents > 0;
                    },
                    children: (_show: unknown) => h(PageRow, {
                      label: "└ subagents",
                      get value() {
                        return family();
                      },
                      labelColor: theme.text.muted,
                      valueColor: theme.text.base,
                    }),
                  }),
                  h(Show, {
                    get when() {
                      return issues() !== "";
                    },
                    children: (_show: unknown) => h(PageRow, {
                      label: "× issues",
                      get value() {
                        return issues();
                      },
                      labelColor: theme.text.muted,
                      get valueColor() {
                        return d().errored > 0
                          ? theme.text.feedback.error.base
                          : theme.text.feedback.warning.base;
                      },
                    }),
                  }),
                  h(Show, {
                    get when() {
                      return d().lastError !== "";
                    },
                    children: (_show: unknown) => h(WrappedRow, {
                      label: "× last error",
                      get value() {
                        return d().lastError;
                      },
                      labelColor: theme.text.muted,
                      valueColor: theme.text.feedback.error.base,
                    }),
                  }),
                  h(Show, {
                    get when() {
                      return d().retried > 0;
                    },
                    children: (_show: unknown) => h(WrappedRow, {
                      label: "↻ retries",
                      get value() {
                        return retries();
                      },
                      labelColor: theme.text.muted,
                      valueColor: theme.text.feedback.warning.base,
                    }),
                  }),
                ],
              }),
              h(Show, {
                get when() {
                  return d().agentSplit.length > 0;
                },
                children: (_show: unknown) => [
                  h("box", { height: 1 }),
                  h(SectionHeader, { title: "Agents", fg: theme.text.base }),
                  h(SplitRows, {
                    get entries() {
                      const parts = fractions(d().agentSplit, (agent) => agent.tokens);
                      return d().agentSplit.map((agent, index) => ({
                        label: clip(agent.name, PAGE_LABEL_WIDTH),
                        value:
                          agent.steps +
                          " steps · " +
                          fmt(agent.tokens) +
                          (agent.busyMs > 0 ? " · " + fmtDuration(agent.busyMs) : "") +
                          (agent.cost > 0 ? " · " + fmtCost(agent.cost) : "") +
                          (agent.cacheHit !== null ? " · ø " + fmtRate(agent.cacheHit) : ""),
                        fraction: parts[index],
                      }));
                    },
                    labelColor: theme.text.muted,
                    valueColor: theme.text.base,
                  }),
                ],
              }),
              h(Show, {
                get when() {
                  return d().modelSplit.length > 0;
                },
                children: (_show: unknown) => [
                  h("box", { height: 1 }),
                  h(SectionHeader, { title: "Models", fg: theme.text.base }),
                  h(SplitRows, {
                    get entries() {
                      const parts = fractions(d().modelSplit, (model) => model.tokens);
                      return d().modelSplit.map((model, index) => ({
                        label: clip(model.id, PAGE_LABEL_WIDTH),
                        value:
                          model.steps +
                          " steps · " +
                          fmt(model.tokens) +
                          (model.cost > 0 ? " · " + fmtCost(model.cost) : "") +
                          (model.cacheHit !== null ? " · ø " + fmtRate(model.cacheHit) : ""),
                        fraction: parts[index],
                      }));
                    },
                    labelColor: theme.text.muted,
                    valueColor: theme.text.base,
                  }),
                ],
              }),
              h(Show, {
                get when() {
                  return d().subagentList.length > 0;
                },
                children: (_show: unknown) => [
                  h("box", { height: 1 }),
                  h("box", {
                    flexDirection: "row",
                    justifyContent: "space-between",
                    width: PAGE_CONTENT_WIDTH,
                    children: [
                      h(SectionHeader, { title: "Subagents", fg: theme.text.base }),
                      h("text", { fg: theme.text.muted, children: "click to open" }),
                    ],
                  }),
                  h(SplitRows, {
                    get entries() {
                      const parts = fractions(d().subagentList, (subagent) => subagent.tokens);
                      return d().subagentList.map((subagent, index) => ({
                        label: clipMiddle(subagent.title || subagent.id, PAGE_LABEL_WIDTH),
                        value: clip(
                          [
                            subagent.agent,
                            subagent.outcome,
                            subagent.spanMs > 0 ? fmtDuration(subagent.spanMs) : "",
                            fmt(subagent.tokens),
                            subagent.cost > 0 ? fmtCost(subagent.cost) : "",
                          ]
                            .filter(Boolean)
                            .join(" · "),
                          PAGE_VALUE_WIDTH,
                        ),
                        fraction: parts[index],
                        valueColor:
                          subagent.outcome === "failed"
                            ? theme.text.feedback.error.base
                            : subagent.outcome === "interrupted"
                              ? theme.text.feedback.warning.base
                              : theme.text.base,
                        onClick: () => openSubagent(subagent.id),
                      }));
                    },
                    labelColor: theme.text.muted,
                    valueColor: theme.text.base,
                  }),
                ],
              }),
              h(Show, {
                get when() {
                  return d().ageMs > 0 || d().busyMs > 0 || d().slowestMs > 0;
                },
                children: (_show: unknown) => [
                  h("box", { height: 1 }),
                  h(SectionHeader, { title: "Timing", fg: theme.text.base }),
                  h(Show, {
                    get when() {
                      return d().ageMs > 0;
                    },
                    children: (_show: unknown) => h(PageRow, {
                      label: "↺ initiated",
                      get value() {
                        return fmtDuration(d().ageMs);
                      },
                      labelColor: theme.text.muted,
                      valueColor: theme.text.base,
                    }),
                  }),
                  h(Show, {
                    get when() {
                      return d().busyMs > 0;
                    },
                    children: (_show: unknown) => h(PageRow, {
                      label: "→ busy",
                      get value() {
                        return (
                          fmtDuration(d().busyMs) +
                          (d().avgStepMs > 0 ? " · " + fmtDuration(d().avgStepMs) + "/step" : "") +
                          (d().busyShare !== null && d().ageMs > 0
                            ? " · " + d().busyShare + "% of age"
                            : "")
                        );
                      },
                      labelColor: theme.text.muted,
                      valueColor: theme.text.base,
                    }),
                  }),
                  h(Show, {
                    get when() {
                      return d().idleMs > 0 && d().busyMs > 0;
                    },
                    children: (_show: unknown) => h(PageRow, {
                      label: "○ idle",
                      get value() {
                        return fmtDuration(d().idleMs);
                      },
                      labelColor: theme.text.muted,
                      valueColor: theme.text.base,
                    }),
                  }),
                  h(Show, {
                    get when() {
                      return d().stepP95Ms > 0;
                    },
                    children: (_show: unknown) => h(PageRow, {
                      label: "→ p95",
                      get value() {
                        return fmtDuration(d().stepP95Ms) + "/step";
                      },
                      labelColor: theme.text.muted,
                      valueColor: theme.text.base,
                    }),
                  }),
                  h(Show, {
                    get when() {
                      return d().slowestMs > 0;
                    },
                    children: (_show: unknown) => h(PageRow, {
                      label: "→ slowest",
                      get value() {
                        return (
                          fmtDuration(d().slowestMs) +
                          (d().slowestAgent ? " · " + clip(d().slowestAgent, MAX_AGENT_SUFFIX) : "") +
                          (d().avgStepMs > 0 && d().slowestMs >= 2 * d().avgStepMs
                            ? " · " + Math.round(d().slowestMs / d().avgStepMs) + "× avg"
                            : "")
                        );
                      },
                      labelColor: theme.text.muted,
                      valueColor: theme.text.base,
                    }),
                  }),
                ],
              }),
            ],
          }),
        }),
      ],
    }),
  });
}
