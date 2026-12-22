import { promptBlocks, type PromptContentBlock } from "../../../../features/sessions/model/attachments";
import type { AgentModel } from "../../../../features/sessions/model/models";
import type { Attachment, RuntimeMode } from "../../../../features/sessions/model/session";
import { nativeCommandInvocation, type NativeCommand } from "../../core/nativeCommands";
import type { HarnessEvent } from "../../core/types";
import { t } from "../../../../shared/i18n";
import {
  asRecord,
  eventsFromAcpUpdate,
  modelsFromSessionNew,
  stringField,
} from "../antigravity/antigravityProtocol";

/**
 * Kova exposes ACP v1 with local tool execution. It reads the desktop app's
 * shared credentials from `~/.kova/credentials.json`, so there is no
 * interactive login over ACP.
 */
export const KOVA_CLIENT_CAPABILITIES = {
  fs: { readTextFile: false, writeTextFile: false },
  terminal: false,
};

/** Kova modes are `agent`, `plan`, and `ask`; `ask` is read-only chat. */
export type KovaModeId = "agent" | "plan" | "ask";

export function kovaModeId(
  _runtimeMode: RuntimeMode,
  planning = false,
): KovaModeId {
  return planning ? "plan" : "agent";
}

export function kovaPromptBlocks(
  text: string,
  attachments: Attachment[] = [],
): PromptContentBlock[] {
  return promptBlocks(text, attachments);
}

export function kovaModelsFromSessionNew(raw: unknown): AgentModel[] {
  const models = modelsFromSessionNew(raw, "kova");
  const options = asRecord(raw)?.configOptions;
  const modelOption = Array.isArray(options)
    ? options.map(asRecord).find((option) => option?.id === "model")
    : undefined;
  const current = String(modelOption?.currentValue ?? "");
  if (!current) return models;
  // Kova's current model is the best default for a new MonoCode session.
  const index = models.findIndex((model) => model.nativeId === current);
  if (index <= 0) return models;
  const [first] = models.splice(index, 1);
  models.unshift(first);
  return models;
}

export function kovaUpdateKind(params: unknown): string {
  const rec = asRecord(params);
  const update = asRecord(rec?.update) ?? rec;
  return String(
    update?.sessionUpdate ?? update?.session_update ?? update?.type ?? "",
  );
}

export function kovaEventsFromUpdate(params: unknown): HarnessEvent[] {
  return eventsFromAcpUpdate(params);
}

/** Kova names the conversation itself and reports it here once it is ready. */
export function kovaSessionTitle(params: unknown): string | null {
  if (kovaUpdateKind(params) !== "session_info_update") return null;
  const rec = asRecord(params);
  const update = asRecord(rec?.update) ?? rec;
  const title = stringField(update ?? {}, "title")?.trim();
  return title || null;
}

export function kovaCommandsFromUpdate(params: unknown): NativeCommand[] | null {
  if (kovaUpdateKind(params) !== "available_commands_update") return null;
  const rec = asRecord(params);
  const update = asRecord(rec?.update) ?? rec;
  const raw = update?.availableCommands ?? update?.available_commands;
  if (!Array.isArray(raw)) return null;
  return kovaCommandsFromList(raw);
}

/** Kova also advertises its commands in the initialize response. */
export function kovaCommandsFromInitialize(raw: unknown): NativeCommand[] {
  const init = asRecord(raw);
  const rawCommands = init?.availableCommands ?? init?.available_commands;
  return Array.isArray(rawCommands) ? kovaCommandsFromList(rawCommands) : [];
}

function kovaCommandsFromList(raw: unknown[]): NativeCommand[] {
  const seen = new Set<string>();
  return raw.flatMap((item) => {
    const command = asRecord(item);
    const name = stringField(command ?? {}, "name")?.trim();
    if (!command || !name || seen.has(name)) return [];
    seen.add(name);
    const input = asRecord(command.input) ?? asRecord(command.inputSchema);
    const args = asRecord(asRecord(input?.properties)?.args);
    const hint =
      stringField(input ?? {}, "hint") ?? stringField(args ?? {}, "description");
    return [
      {
        name,
        description: String(command.description ?? "").trim(),
        invocation: nativeCommandInvocation("kova", name),
        source: "kova" as const,
        ...(hint ? { inputHint: hint } : {}),
      },
    ];
  });
}

function authHelp(): string {
  return t(
    "Open the Kova desktop app once so it exports its model credentials, or add the provider API key in Kova's model settings.",
  );
}

export function kovaStartupError(error: unknown): Error {
  const detail = errorDetail(error);
  if (/not found|no such file|enoent/i.test(detail)) {
    return new Error(
      t(
        "Kova worker not found. Install the Kova app, or set the kova-worker path in Settings > Providers.",
      ),
    );
  }
  if (/timed out/i.test(detail)) {
    return new Error(
      t("Kova did not start. {help}", { help: authHelp() }),
    );
  }
  return new Error(t("Kova did not start. {detail}", { detail }));
}

export function kovaTurnError(error: unknown): Error {
  const detail = errorDetail(error);
  if (
    /auth|credential|api key|sign ?in|log ?in|unauthor|401|403/i.test(detail)
  ) {
    return new Error(`${detail}\n\n${authHelp()}`);
  }
  if (/timed out/i.test(detail)) {
    return new Error(
      t("Kova stopped responding before the turn finished."),
    );
  }
  return new Error(detail);
}

export function kovaSessionMissing(error: unknown): boolean {
  return /session.*not found|not found.*session|no such session|unknown session/i.test(
    errorDetail(error),
  );
}

export function kovaRestoreError(error: unknown): Error {
  const detail = errorDetail(error);
  if (/timed out/i.test(detail)) {
    return new Error(
      t("Kova timed out restoring the previous conversation. Send again to retry."),
    );
  }
  return new Error(
    t("Kova could not restore the previous conversation. {detail}", {
      detail,
    }),
  );
}

function errorDetail(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).trim();
}
