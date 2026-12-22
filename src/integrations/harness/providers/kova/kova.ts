import { nativeModelId } from "../../../../features/sessions/model/models";
import type { RuntimeMode, ToolPreview } from "../../../../features/sessions/model/session";
import { AcpClient } from "../../core/acp";
import {
  killChild,
  resolveKovaBinary,
  spawnChild,
  unwatchChild,
  watchChild,
} from "../../core/child";
import type { NativeCommand } from "../../core/nativeCommands";
import type {
  ApprovalDecision,
  CompactContextInput,
  HarnessEvent,
  HarnessSessionInput,
  SendTurnInput,
  SteerTurnInput,
} from "../../core/types";
import {
  extractModelConfigId,
  permissionOptionId,
  permissionRequestFromAcp,
  readConfigOptions,
  resolveSettingConfigId,
  sessionIdFromResult,
  type SessionConfigOption,
} from "../antigravity/antigravityProtocol";
import {
  KOVA_CLIENT_CAPABILITIES,
  kovaCommandsFromInitialize,
  kovaCommandsFromUpdate,
  kovaEventsFromUpdate,
  kovaModeId,
  kovaPromptBlocks,
  kovaRestoreError,
  kovaSessionMissing,
  kovaSessionTitle,
  kovaStartupError,
  kovaTurnError,
} from "./kovaProtocol";

type SetupResult = {
  sessionId?: string;
  configOptions?: unknown;
};

type LiveTool = {
  title?: string;
  kind?: string;
  preview?: ToolPreview;
};

type Live = {
  threadId: string;
  acp: AcpClient;
  acpSessionId: string;
  cwd: string;
  configOptions: SessionConfigOption[];
  modelConfigId: string;
  modeConfigId?: string;
  muteUpdates: boolean;
  cancelled: boolean;
  promptInFlight: boolean;
  runtimeMode: RuntimeMode;
  planning: boolean;
  onEvent: (event: HarnessEvent) => void;
  approvals: Map<number, (decision: ApprovalDecision) => void>;
  tools: Map<string, LiveTool>;
  turns: Promise<void>;
};

type Resume = { acpSessionId: string; cwd: string };

/** A child that is still starting; stop and cancel must reach it before it is live. */
type Startup = {
  acp: AcpClient | null;
  stopped: boolean;
  cancelled: boolean;
};

const INIT_TIMEOUT_MS = 20_000;
const SESSION_TIMEOUT_MS = 60_000;
const CONTROL_TIMEOUT_MS = 20_000;
const PROMPT_TIMEOUT_MS = 30 * 60_000;
const TITLE_TIMEOUT_MS = 90_000;

const liveByThread = new Map<string, Live>();
const resumeByThread = new Map<string, Resume>();
const startups = new Map<string, Startup>();
const cancelledThreads = new Set<string>();
const commandsByThread = new Map<string, NativeCommand[]>();
const commandListeners = new Set<
  (threadId: string, commands: NativeCommand[]) => void
>();
const titlesByThread = new Map<string, string>();
const titleWaiters = new Map<string, Set<(title: string) => void>>();
let approvalSeq = 0;

/** Live Kova adapter. Spawns `kova-worker --acp` over standard ACP. */
export async function sendKovaTurn(input: SendTurnInput): Promise<void> {
  let live: Live;
  try {
    live = await ensureLive(input);
  } catch (error) {
    cancelledThreads.delete(input.sessionId);
    startups.delete(input.sessionId);
    throw kovaStartupError(error);
  }
  if (cancelledThreads.delete(input.sessionId)) return;

  live.onEvent = input.onEvent;
  live.runtimeMode = input.runtimeMode;
  live.planning = input.intent === "plan";
  live.turns = live.turns
    .catch(() => undefined)
    .then(async () => {
      live.cancelled = false;
      live.muteUpdates = false;
      try {
        await applySessionConfig(live, input);
        if (live.cancelled) return;
        await prompt(live, kovaPromptBlocks(input.text, input.attachments), input);
      } catch (error) {
        if (live.cancelled) return;
        throw error;
      }
    });

  try {
    await live.turns;
  } catch (error) {
    if (liveByThread.get(input.sessionId) === live) {
      await stopKovaSession(input.sessionId);
    }
    throw kovaTurnError(error);
  }
}

/** Kova advertises `/compact` as an ordinary command. */
export async function compactKovaContext(
  input: CompactContextInput,
): Promise<void> {
  const live = await ensureLive(input);
  live.onEvent = input.onEvent;
  live.runtimeMode = input.runtimeMode;
  live.planning = input.intent === "plan";
  live.turns = live.turns
    .catch(() => undefined)
    .then(async () => {
      live.cancelled = false;
      live.muteUpdates = false;
      await prompt(live, kovaPromptBlocks("/compact"));
    });
  await live.turns;
}

export async function steerKovaTurn(_input: SteerTurnInput): Promise<void> {
  throw new Error("Kova does not support steering an in-flight turn");
}

export function respondKovaApproval(
  sessionId: string,
  requestId: number,
  decision: ApprovalDecision,
): void {
  liveByThread.get(sessionId)?.approvals.get(requestId)?.(decision);
}

export async function cancelKovaTurn(sessionId: string): Promise<void> {
  const live = liveByThread.get(sessionId);
  if (!live) {
    const startup = startups.get(sessionId);
    if (startup) startup.cancelled = true;
    cancelledThreads.add(sessionId);
    return;
  }
  live.cancelled = true;
  live.muteUpdates = true;
  live.promptInFlight = false;
  resolveApprovals(live);
  live.acp.rejectPending(new Error("cancelled"));
  await live.acp
    .notify("session/cancel", { sessionId: live.acpSessionId })
    .catch(() => undefined);
}

export async function stopKovaSession(sessionId: string): Promise<void> {
  cancelledThreads.delete(sessionId);
  const startup = startups.get(sessionId);
  if (startup) {
    startups.delete(sessionId);
    startup.stopped = true;
    startup.acp?.close(new Error("Kova session stopped"));
  }
  const live = liveByThread.get(sessionId);
  liveByThread.delete(sessionId);
  if (live) {
    live.muteUpdates = true;
    live.cancelled = true;
    resolveApprovals(live);
    live.acp.close();
  }
  unwatchChild(sessionId);
  await killChild(sessionId).catch(() => undefined);
}

export async function forgetKovaSession(sessionId: string): Promise<void> {
  resumeByThread.delete(sessionId);
  commandsByThread.delete(sessionId);
  titlesByThread.delete(sessionId);
  titleWaiters.delete(sessionId);
  await stopKovaSession(sessionId);
}

export function bindKovaSession(
  threadId: string,
  acpSessionId: string,
  cwd: string,
): void {
  const sessionId = acpSessionId.trim();
  if (!threadId || !sessionId || !cwd.trim()) return;
  resumeByThread.set(threadId, { acpSessionId: sessionId, cwd });
}

/** The slash commands the live Kova session advertised, if any yet. */
export function kovaSessionCommands(
  threadId: string,
): NativeCommand[] | undefined {
  return commandsByThread.get(threadId);
}

export function subscribeKovaCommands(
  listener: (threadId: string, commands: NativeCommand[]) => void,
): () => void {
  commandListeners.add(listener);
  return () => {
    commandListeners.delete(listener);
  };
}

/** Kova titles its own sessions and reports the result in `session_info_update`. */
export function waitForKovaSessionTitle(
  threadId: string,
  timeoutMs = TITLE_TIMEOUT_MS,
): Promise<string | null> {
  const ready = titlesByThread.get(threadId);
  if (ready) return Promise.resolve(ready);
  return new Promise((resolve) => {
    let waiters = titleWaiters.get(threadId);
    if (!waiters) titleWaiters.set(threadId, (waiters = new Set()));
    waiters.add(resolve);
    setTimeout(() => {
      waiters?.delete(resolve);
      if (waiters?.size === 0) titleWaiters.delete(threadId);
      resolve(titlesByThread.get(threadId) ?? null);
    }, timeoutMs);
  });
}

async function ensureLive(input: HarnessSessionInput): Promise<Live> {
  const existing = liveByThread.get(input.sessionId);
  if (existing && existing.cwd === input.cwd) {
    existing.onEvent = input.onEvent;
    existing.runtimeMode = input.runtimeMode;
    existing.planning = input.intent === "plan";
    return existing;
  }
  if (existing) {
    resumeByThread.delete(input.sessionId);
    await stopKovaSession(input.sessionId);
  }

  const resume = resumeByThread.get(input.sessionId);
  const canLoad = resume != null && resume.cwd === input.cwd;
  if (resume && resume.cwd !== input.cwd) {
    resumeByThread.delete(input.sessionId);
  }

  const { path } = await resolveKovaBinary();
  const liveRef: { current: Live | null } = { current: null };
  let acp: AcpClient;
  acp = new AcpClient(input.sessionId, {
    onNotification: (method, params) => {
      const live = liveRef.current;
      if (!live || live.muteUpdates) return;
      if (method === "session/update") handleSessionUpdate(live, params);
    },
    onRequest: (id, method, params) => {
      const live = liveRef.current;
      if (!live) {
        void acp
          .respondError(id, {
            code: -32601,
            message: `Method not found: ${method}`,
          })
          .catch(() => undefined);
        return;
      }
      if (method === "session/request_permission") {
        void handlePermission(live, id, params).catch(() => undefined);
        return;
      }
      void acp
        .respondError(id, { code: -32601, message: `Method not found: ${method}` })
        .catch(() => undefined);
    },
  });
  const startup: Startup = { acp, stopped: false, cancelled: false };
  startups.set(input.sessionId, startup);

  watchChild(
    input.sessionId,
    (line) => acp.pushLine(line),
    (code) => {
      const live = liveRef.current;
      if (live) {
        live.cancelled = true;
        resolveApprovals(live);
        if (!live.muteUpdates) live.onEvent({ type: "session.ended", code });
      }
      acp.close(new Error("Kova worker exited"));
      if (liveByThread.get(input.sessionId) === live) {
        liveByThread.delete(input.sessionId);
      }
    },
  );

  try {
    await spawnChild(input.sessionId, path, ["--acp"], input.cwd, undefined, "kova");
    const init = await acp.request(
      "initialize",
      {
        protocolVersion: 1,
        clientCapabilities: KOVA_CLIENT_CAPABILITIES,
        clientInfo: { name: "monocode", version: "0.1.0" },
      },
      INIT_TIMEOUT_MS,
    );
    const initialCommands = kovaCommandsFromInitialize(init);
    if (initialCommands.length > 0) {
      commandsByThread.set(input.sessionId, initialCommands);
      for (const listener of commandListeners) {
        listener(input.sessionId, initialCommands);
      }
    }

    let setup: SetupResult | undefined;
    let acpSessionId: string | undefined;
    let didLoad = false;
    let restoreError: unknown;

    if (canLoad && resume) {
      try {
        setup = await acp.request<SetupResult>(
          "session/load",
          {
            sessionId: resume.acpSessionId,
            cwd: input.cwd,
            mcpServers: [],
          },
          SESSION_TIMEOUT_MS,
        );
        acpSessionId = resume.acpSessionId;
        didLoad = true;
      } catch (error) {
        // A conversation Kova no longer has can be replaced; anything else
        // must not silently become a brand-new session.
        if (!kovaSessionMissing(error)) restoreError = error;
      }
    }

    if (restoreError) throw kovaRestoreError(restoreError);

    if (!acpSessionId) {
      setup = await acp.request<SetupResult>(
        "session/new",
        { cwd: input.cwd, mcpServers: [] },
        SESSION_TIMEOUT_MS,
      );
      acpSessionId = sessionIdFromResult(setup);
    }
    if (!acpSessionId) throw new Error("Kova did not return a session id");

    if (startup.stopped) {
      throw new Error("Kova session stopped");
    }

    const configOptions = readConfigOptions(setup?.configOptions);
    const live: Live = {
      threadId: input.sessionId,
      acp,
      acpSessionId,
      cwd: input.cwd,
      configOptions,
      modelConfigId: extractModelConfigId(configOptions),
      modeConfigId: configOptions.find((option) => option.id === "mode")?.id,
      muteUpdates: didLoad,
      cancelled: startup.cancelled,
      promptInFlight: false,
      runtimeMode: input.runtimeMode,
      planning: input.intent === "plan",
      onEvent: input.onEvent,
      approvals: new Map(),
      tools: new Map(),
      turns: Promise.resolve(),
    };
    liveRef.current = live;
    startups.delete(input.sessionId);
    liveByThread.set(input.sessionId, live);
    resumeByThread.set(input.sessionId, {
      acpSessionId,
      cwd: input.cwd,
    });
    live.onEvent({
      type: "session.providerBound",
      providerSessionId: acpSessionId,
    });
    if (!didLoad) live.onEvent({ type: "session.started" });
    return live;
  } catch (error) {
    startup.stopped = true;
    acp.close(error instanceof Error ? error : new Error(String(error)));
    startups.delete(input.sessionId);
    await stopKovaSession(input.sessionId);
    throw error;
  }
}

async function applySessionConfig(
  live: Live,
  input: HarnessSessionInput,
): Promise<void> {
  const mode = kovaModeId(input.runtimeMode, input.intent === "plan");
  try {
    await live.acp.request(
      "session/set_mode",
      { sessionId: live.acpSessionId, modeId: mode },
      CONTROL_TIMEOUT_MS,
    );
  } catch {
    if (live.modeConfigId) {
      await setConfigOption(live, live.modeConfigId, mode).catch(() => undefined);
    }
  }

  const base = input.model === "kova:default" ? "" : nativeModelId(input.model);
  if (base) {
    try {
      await setConfigOption(live, live.modelConfigId, base);
    } catch {
      await live.acp
        .request(
          "session/set_model",
          { sessionId: live.acpSessionId, modelId: base },
          CONTROL_TIMEOUT_MS,
        )
        .catch(() => undefined);
    }
  }

  for (const [settingId, value] of Object.entries(input.modelSettings ?? {})) {
    const configId = resolveSettingConfigId(live.configOptions, settingId);
    if (!configId) continue;
    await setConfigOption(live, configId, value).catch(() => undefined);
  }
}

async function setConfigOption(
  live: Live,
  configId: string,
  value: string,
): Promise<void> {
  await live.acp.request(
    "session/set_config_option",
    { sessionId: live.acpSessionId, configId, value },
    CONTROL_TIMEOUT_MS,
  );
}

async function prompt(
  live: Live,
  blocks: ReturnType<typeof kovaPromptBlocks>,
  input?: { onAccepted?: () => void },
): Promise<void> {
  if (blocks.length === 0) return;
  live.promptInFlight = true;
  try {
    const pending = live.acp.request(
      "session/prompt",
      { sessionId: live.acpSessionId, prompt: blocks },
      PROMPT_TIMEOUT_MS,
    );
    input?.onAccepted?.();
    await pending;
  } finally {
    live.promptInFlight = false;
  }
  if (live.cancelled) return;
  live.onEvent({ type: "message.completed" });
  live.onEvent({ type: "reasoning.completed" });
}

function handleSessionUpdate(live: Live, params: unknown) {
  const title = kovaSessionTitle(params);
  if (title) {
    titlesByThread.set(live.threadId, title);
    const waiters = titleWaiters.get(live.threadId);
    if (waiters) {
      titleWaiters.delete(live.threadId);
      for (const resolve of waiters) resolve(title);
    }
    return;
  }

  const commands = kovaCommandsFromUpdate(params);
  if (commands) {
    commandsByThread.set(live.threadId, commands);
    for (const listener of commandListeners) listener(live.threadId, commands);
    return;
  }

  for (const event of kovaEventsFromUpdate(params)) {
    if (event.type === "tool.updated") {
      const known = live.tools.get(event.callId) ?? {};
      live.tools.set(event.callId, {
        title: event.title ?? known.title,
        kind: event.kind ?? known.kind,
        preview: event.preview ?? known.preview,
      });
    }
    live.onEvent(event);
  }
}

async function handlePermission(
  live: Live,
  id: number,
  params: unknown,
) {
  const request = permissionRequestFromAcp(params);
  const known = request.callId ? live.tools.get(request.callId) : undefined;
  const kind = request.kind ?? known?.kind;
  const title =
    request.title !== "Permission"
      ? request.title
      : known?.title ?? request.title;
  const preview = request.preview ?? known?.preview;

  let optionId: string | null;
  if (
    !live.promptInFlight ||
    live.cancelled ||
    live.muteUpdates ||
    request.optionIds.length === 0
  ) {
    optionId = null;
  } else if (live.planning) {
    optionId = permissionOptionId(
      kind === "read" || kind === "search" ? "allow" : "deny",
      request.optionIds,
      request.optionKinds,
    );
  } else if (live.runtimeMode === "full-access") {
    optionId = allowOnce(request.optionIds, request.optionKinds);
  } else if (live.runtimeMode === "auto-accept-edits" && kind === "edit") {
    optionId = allowOnce(request.optionIds, request.optionKinds);
  } else {
    const requestId = ++approvalSeq;
    const pending = new Promise<ApprovalDecision>((resolve) => {
      live.approvals.set(requestId, resolve);
    });
    live.onEvent({
      type: "approval.requested",
      requestId,
      title,
      kind,
      callId: request.callId,
      preview,
    });
    const decision = await pending;
    live.approvals.delete(requestId);
    live.onEvent({ type: "approval.resolved", requestId, decision });
    optionId = live.cancelled
      ? null
      : decision === "allow"
        ? allowOnce(request.optionIds, request.optionKinds)
        : permissionOptionId("deny", request.optionIds, request.optionKinds);
  }

  await live.acp.respond(id, {
    outcome: optionId
      ? { outcome: "selected", optionId }
      : { outcome: "cancelled" },
  });
}

/**
 * One approval must not grant standing access: Kova's `allow_always` options
 * remember the tool for the project or user. Prefer the one-time option.
 */
function allowOnce(
  optionIds: string[],
  optionKinds: Record<string, string>,
): string | null {
  return (
    optionIds.find((id) => optionKinds[id] === "allow_once") ??
    optionIds.find((id) => id === "allow_once" || id === "allow-once") ??
    null
  );
}

function resolveApprovals(live: Live): void {
  for (const resolve of live.approvals.values()) resolve("deny");
  live.approvals.clear();
}
