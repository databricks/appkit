import { getResponse, http } from "msw";

export function stream(data: string) {
  return new Response(data, {
    headers: { "Content-Type": "text/event-stream; charset=utf-8" },
  });
}

export const handlers = [
  http.post("*/design/__fixtures/sample/deliveries", () =>
    stream(
      'data: {"type":"result","data":[{"destination":"Sample Lisbon"}]}\n\n',
    ),
  ),
  http.post("*/design/__fixtures/second/deliveries", () =>
    stream(
      'data: {"type":"result","data":[{"destination":"Sample Paris"}]}\n\n',
    ),
  ),
  http.post("*/design/__fixtures/empty/deliveries", () =>
    stream('data: {"type":"result","data":[]}\n\n'),
  ),
  http.post("*/design/__fixtures/error/deliveries", () =>
    stream('data: {"error":"Fixture unavailable","code":"INTERNAL_ERROR"}\n\n'),
  ),
];

export function resolveFixture(request: Request) {
  return getResponse(handlers, request);
}
