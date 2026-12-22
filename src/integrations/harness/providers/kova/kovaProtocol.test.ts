import { describe, expect, it } from "vitest";
import {
  kovaCommandsFromInitialize,
  kovaCommandsFromUpdate,
  kovaEventsFromUpdate,
  kovaModeId,
  kovaModelsFromSessionNew,
  kovaSessionTitle,
} from "./kovaProtocol";

const update = (body: Record<string, unknown>) => ({
  sessionId: "s1",
  update: body,
});

describe("kova presence", () => {
  it("uses Kova's agent and plan modes", () => {
    expect(kovaModeId("supervised")).toBe("agent");
    expect(kovaModeId("full-access")).toBe("agent");
    expect(kovaModeId("supervised", true)).toBe("plan");
  });

  it("reads models and thinking levels from ACP config options", () => {
    const models = kovaModelsFromSessionNew({
      sessionId: "s1",
      configOptions: [
        {
          id: "model",
          category: "model",
          currentValue: "anthropic/claude-sonnet-4-6",
          options: [
            {
              value: "anthropic/claude-sonnet-4-6",
              name: "Claude Sonnet 4.6 · Anthropic",
            },
            { value: "openai/gpt-5.4", name: "GPT-5.4 · OpenAI" },
          ],
        },
        {
          id: "thinking_effort",
          category: "thought_level",
          currentValue: "high",
          options: [
            { value: "off", name: "off" },
            { value: "low", name: "low" },
            { value: "high", name: "high" },
          ],
        },
      ],
    });
    expect(models.map((model) => model.id)).toEqual([
      "kova:anthropic/claude-sonnet-4-6",
      "kova:openai/gpt-5.4",
    ]);
    expect(models[0].nativeId).toBe("anthropic/claude-sonnet-4-6");
    expect(models[0].settings?.[0]).toMatchObject({
      id: "effort",
      value: "high",
    });
  });

  it("maps message, thought, and tool updates", () => {
    const events = kovaEventsFromUpdate(
      update({
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "hello" },
      }),
    );
    expect(events).toEqual([{ type: "message.delta", text: "hello" }]);

    expect(
      kovaEventsFromUpdate(
        update({
          sessionUpdate: "agent_thought_chunk",
          content: { type: "text", text: "thinking" },
        }),
      ),
    ).toEqual([{ type: "reasoning.delta", text: "thinking" }]);

    expect(
      kovaEventsFromUpdate(
        update({
          sessionUpdate: "tool_call",
          toolCallId: "call-1",
          title: "Read src/app.ts",
          kind: "read",
          status: "pending",
        }),
      ),
    ).toMatchObject([{ type: "tool.updated", callId: "call-1" }]);
  });

  it("reads Kova's title and available commands", () => {
    expect(
      kovaSessionTitle(update({ sessionUpdate: "session_info_update", title: "Fix login" })),
    ).toBe("Fix login");
    expect(kovaSessionTitle(update({ sessionUpdate: "agent_message_chunk" }))).toBe(
      null,
    );

    const commands = kovaCommandsFromUpdate(
      update({
        sessionUpdate: "available_commands_update",
        availableCommands: [
          { name: "compact", description: "Compact the context" },
          { name: "review", description: "Review changes" },
        ],
      }),
    );
    expect(commands?.map((command) => command.name)).toEqual([
      "compact",
      "review",
    ]);
    expect(commands?.[0].source).toBe("kova");

    const initial = kovaCommandsFromInitialize({
      availableCommands: [
        {
          name: "init",
          description: "Initialize the project",
          inputSchema: {
            type: "object",
            properties: { args: { type: "string", description: "extra" } },
          },
        },
      ],
    });
    expect(initial).toEqual([
      expect.objectContaining({
        name: "init",
        source: "kova",
        inputHint: "extra",
      }),
    ]);
  });
});
