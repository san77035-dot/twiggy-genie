import assert from "node:assert/strict";
import { after, test } from "node:test";
import { simulateReadableStream } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { app } from "../src/app.js";
import { db } from "../src/db.js";
import { isYes, settings } from "../src/genie.js";

const server = app.listen(0);
const base = `http://localhost:${(server.address() as { port: number }).port}`;
after(async () => {
  server.close();
  await db.end();
});

type Step = [tool: string, args: object] | string;

/** A fake AI that does exactly what the script says, so no key is needed. */
function scripted(steps: Step[]) {
  let n = 0;
  const count = { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0, text: 1, reasoning: 0 };
  return new MockLanguageModelV4({
    doStream: async () => {
      const step = steps[n++] ?? "Done.";
      const body = typeof step === "string"
        ? [{ type: "text-start", id: "t" }, { type: "text-delta", id: "t", delta: step }, { type: "text-end", id: "t" }]
        : [{ type: "tool-call", toolCallId: `c${n}`, toolName: step[0], input: JSON.stringify(step[1]) }];
      const finishReason = { unified: typeof step === "string" ? "stop" : "tool-calls", raw: undefined };
      return {
        stream: simulateReadableStream({
          chunks: [{ type: "stream-start", warnings: [] }, ...body,
            { type: "finish", finishReason, usage: { inputTokens: count, outputTokens: count } }] as any,
        }),
      };
    },
  });
}

async function newChat() {
  const res = await fetch(`${base}/api/eval/token`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ diet: "nonveg", city: "Bengaluru" }),
  });
  const { token } = (await res.json()) as { token: string };
  return async (message: string, steps: Step[]) => {
    settings.model = scripted(steps);
    const reply = await fetch(`${base}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ message }),
    });
    const events = (await reply.text()).trim().split("\n").map((line) => JSON.parse(line));
    assert.ok(!events.some((e) => e.type === "error"), "Genie returned an error");
    return { events, ordered: events.some((e) => e.type === "order") };
  };
}

const add = (quantity: number): Step => ["add_to_cart", { dishId: "D0001", quantity }];
const preview: Step = ["preview_order", {}];
const place: Step = ["place_order", { confirmationId: "00000000-0000-4000-8000-000000000000" }];

test("only a clear yes counts", () => {
  for (const text of ["yes", "Yes, please.", "haan", "place the order"]) assert.ok(isYes(text), text);
  for (const text of ["no", "yes but make it two", "not okay", "order something spicy"]) assert.ok(!isYes(text), text);
});

test("cannot order in the same message as the bill; can after yes", async () => {
  const say = await newChat();
  const first = await say("order a dosa", [add(1), preview, place, "Shall I place it?"]);
  assert.equal(first.ordered, false);
  assert.ok(first.events.some((e) => e.type === "preview"));
  assert.equal((await say("what is in it?", [place, "A dosa."])).ordered, false);
  assert.equal((await say("yes", [preview, place, "Placed."])).ordered, true);
});

test("a large order needs yes twice", async () => {
  const say = await newChat();
  await say("10 dosas", [add(10), preview, "Shall I place it?"]);
  assert.equal((await say("yes", [place, "Please confirm once more."])).ordered, false);
  assert.equal((await say("yes", [place, "Placed."])).ordered, true);
});