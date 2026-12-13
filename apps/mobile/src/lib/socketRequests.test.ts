import { expect, test } from "bun:test";
import { SocketRequests } from "./socketRequests";

function setup() {
  const sent: Array<{ requestId: string; route: string; input: unknown }> = [];
  const requests = new SocketRequests();
  const send = async (message: unknown) => void sent.push(message as (typeof sent)[number]);
  return { requests, sent, call: (route: string, limit = 1000) => requests.request(route, { a: 1 }, limit, send) };
}

test("answers reach the request they belong to, in any order", async () => {
  const { requests, sent, call } = setup();
  const first = call("one");
  const second = call("two");
  expect(sent.map(({ route, input }) => ({ route, input }))).toEqual([
    { route: "one", input: { a: 1 } },
    { route: "two", input: { a: 1 } },
  ]);
  requests.handle({ requestId: "ping-1", ok: true });
  requests.handle({ requestId: sent[1]?.requestId, ok: true, output: "second" });
  requests.handle({ requestId: sent[0]?.requestId, ok: true, output: "first" });
  expect(await Promise.all([first, second])).toEqual(["first", "second"]);
});

test("a failed route rejects with the server's error", async () => {
  const { requests, sent, call } = setup();
  const request = call("one");
  requests.handle({ requestId: sent[0]?.requestId, ok: false, error: { code: "nope", message: "Not today" } });
  await expect(request).rejects.toMatchObject({ code: "nope", message: "Not today" });
});

test("a silent server and a dropped connection reject instead of waiting forever", async () => {
  const { requests, call } = setup();
  await expect(call("slow", 5)).rejects.toMatchObject({ code: "request_timeout" });
  const lost = call("lost");
  requests.failAll();
  await expect(lost).rejects.toMatchObject({ code: "connection_lost" });
  const unsent = requests.request("one", {}, 1000, () => Promise.reject(new Error("closed")));
  await expect(unsent).rejects.toMatchObject({ code: "connection_lost" });
});
