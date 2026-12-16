import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";

vi.mock("../genie-query-visualization", () => ({
  GenieQueryVisualization: (props: {
    chartImageUrl?: string;
    chartImageAlt?: string;
  }) => (
    <div
      data-testid="query-result"
      data-chart-image={props.chartImageUrl}
      data-chart-alt={props.chartImageAlt}
    />
  ),
}));

import { GenieChatMessage } from "../genie-chat-message";
import type { GenieMessageItem, GenieStatementResponse } from "../types";

const queryResult: GenieStatementResponse = {
  manifest: { schema: { columns: [{ name: "country" }] } },
  result: { dataArray: [["Japan"]] },
};

function assistant(overrides: Partial<GenieMessageItem>): GenieMessageItem {
  return {
    id: "msg-1",
    role: "assistant",
    content: "Japan has the most.",
    status: "COMPLETED",
    attachments: [],
    queryResults: new Map(),
    ...overrides,
  };
}

describe("GenieChatMessage", () => {
  afterEach(cleanup);

  test("hands Genie's chart to the query result, which keeps its table", () => {
    render(
      <GenieChatMessage
        message={assistant({
          attachments: [
            { attachmentId: "query-1", query: { title: "Franchises" } },
            {
              attachmentId: "viz-1",
              viz: {
                title: "Franchises by Country",
                queryAttachmentId: "query-1",
              },
            },
          ],
          queryResults: new Map([["query-1", queryResult]]),
          visualizationUrls: { "viz-1": "/api/genie/a/viz-1.png" },
        })}
      />,
    );

    const result = screen.getByTestId("query-result");
    expect(result.getAttribute("data-chart-image")).toBe(
      "/api/genie/a/viz-1.png",
    );
    expect(screen.queryByRole("img")).toBeNull();
  });

  test("shows Genie's chart as an image while there's no query result", () => {
    render(
      <GenieChatMessage
        message={assistant({
          attachments: [
            { attachmentId: "query-1", query: { title: "Franchises" } },
            {
              attachmentId: "viz-1",
              viz: {
                title: "Franchises by Country",
                queryAttachmentId: "query-1",
              },
            },
          ],
          visualizationUrls: { "viz-1": "/api/genie/a/viz-1.png" },
        })}
      />,
    );

    const img = screen.getByRole("img", { name: "Franchises by Country" });
    expect(img.getAttribute("src")).toBe("/api/genie/a/viz-1.png");
    expect(screen.queryByTestId("query-result")).toBeNull();
  });

  test("describes a chat-mode chart by its query's description", () => {
    render(
      <GenieChatMessage
        message={assistant({
          attachments: [
            {
              attachmentId: "query-1",
              query: {
                description:
                  "You want to see the number of franchises by size.",
                query: "SELECT size, COUNT(*) FROM franchises GROUP BY size",
              },
            },
            { attachmentId: "viz-1", viz: { queryAttachmentId: "query-1" } },
          ],
          visualizationUrls: { "viz-1": "/api/genie/a/viz-1.png" },
        })}
      />,
    );

    expect(
      screen.getByRole("img", {
        name: "You want to see the number of franchises by size.",
      }),
    ).toBeTruthy();
  });

  test("names a chat-mode chart in the result by its query's title first", () => {
    render(
      <GenieChatMessage
        message={assistant({
          attachments: [
            {
              attachmentId: "query-1",
              query: { title: "Franchises", description: "Franchise counts." },
            },
            { attachmentId: "viz-1", viz: { queryAttachmentId: "query-1" } },
          ],
          queryResults: new Map([["query-1", queryResult]]),
          visualizationUrls: { "viz-1": "/api/genie/a/viz-1.png" },
        })}
      />,
    );

    expect(
      screen.getByTestId("query-result").getAttribute("data-chart-alt"),
    ).toBe("Franchises");
  });

  test("leaves the query result alone for a query without a visualization", () => {
    render(
      <GenieChatMessage
        message={assistant({
          attachments: [
            { attachmentId: "query-1", query: { title: "Franchises" } },
          ],
          queryResults: new Map([["query-1", queryResult]]),
        })}
      />,
    );

    const result = screen.getByTestId("query-result");
    expect(result.getAttribute("data-chart-image")).toBeNull();
    expect(screen.queryByRole("img")).toBeNull();
  });

  test("shows the agent's reasoning", () => {
    render(
      <GenieChatMessage
        message={assistant({
          content: "",
          reasoning: ["Counting franchises."],
        })}
      />,
    );

    expect(screen.getByText("Thinking")).toBeTruthy();
    expect(screen.getByText("Counting franchises.")).toBeTruthy();
  });
});

describe("GenieChatMessage markdown", () => {
  afterEach(cleanup);

  function renderContent(content: string) {
    return render(<GenieChatMessage message={assistant({ content })} />)
      .container;
  }

  test("renders GFM tables, lists, code and line breaks", () => {
    const container = renderContent(
      [
        "first line",
        "second line",
        "",
        "| Country | Count |",
        "| --- | --- |",
        "| Japan | 3 |",
        "",
        "- one",
        "- two",
        "",
        "1. first",
        "",
        "Run `SELECT 1` or:",
        "",
        "```sql",
        "SELECT *",
        "```",
        "",
        "See [docs](https://example.com/docs).",
      ].join("\n"),
    );

    expect(container.querySelector("p br")).not.toBeNull();
    expect(container.querySelector("table th")?.textContent).toBe("Country");
    expect(container.querySelector("table td")?.textContent).toBe("Japan");
    expect(container.querySelectorAll("ul li")).toHaveLength(2);
    expect(container.querySelector("ol li")?.textContent).toBe("first");
    expect(container.querySelector("p code")?.textContent).toBe("SELECT 1");
    expect(container.querySelector("pre code")?.textContent).toBe("SELECT *\n");
    expect(container.querySelector("a")?.getAttribute("href")).toBe(
      "https://example.com/docs",
    );
  });

  test("renders safe raw HTML tags", () => {
    const container = renderContent(
      "Total: <b>42</b><br>rows\n\n<details><summary>More</summary>Hidden</details>",
    );

    expect(container.querySelector("b")?.textContent).toBe("42");
    expect(container.querySelector("p br")).not.toBeNull();
    expect(container.querySelector("details summary")?.textContent).toBe(
      "More",
    );
  });

  const xssPayloads: Record<string, string> = {
    "script tag": "<script>alert(1)</script>",
    "img onerror": '<img src="x" onerror="alert(1)">',
    "svg onload": '<svg onload="alert(1)"><circle /></svg>',
    iframe: '<iframe src="https://evil.example"></iframe>',
    "on* attribute": '<b onclick="alert(1)" onmouseover="alert(1)">hi</b>',
    "raw javascript: href": '<a href="javascript:alert(1)">x</a>',
    "markdown javascript: link": "[x](javascript:alert(1))",
    "mixed-case javascript: link": "[x](JaVaScRiPt:alert(1))",
    "markdown javascript: image": "![x](javascript:alert(1))",
    "data: link":
      "[x](data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==)",
    "vbscript: link": "[x](vbscript:msgbox(1))",
    "style tag": "<style>body{display:none}</style>",
    "form action":
      '<form action="javascript:alert(1)"><button>go</button></form>',
  };

  test.each(Object.entries(xssPayloads))("strips %s", (_name, payload) => {
    const container = renderContent(`before ${payload} after`);

    expect(
      container.querySelector("script, iframe, object, embed, style"),
    ).toBeNull();
    for (const el of container.querySelectorAll("*")) {
      for (const attr of el.attributes) {
        expect(attr.name).not.toMatch(/^on/i);
        if (["href", "src", "action"].includes(attr.name)) {
          expect(attr.value.trim()).not.toMatch(
            /^(javascript|data|vbscript):/i,
          );
        }
      }
    }
  });
});
