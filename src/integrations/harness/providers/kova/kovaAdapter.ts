import type { NativeCommandProvider } from "../../core/nativeCommands";
import { registerHarness, type HarnessAdapter } from "../../core/registry";
import {
  bindKovaSession,
  cancelKovaTurn,
  compactKovaContext,
  forgetKovaSession,
  kovaSessionCommands,
  respondKovaApproval,
  sendKovaTurn,
  steerKovaTurn,
  stopKovaSession,
  subscribeKovaCommands,
  waitForKovaSessionTitle,
} from "./kova";
import { refreshKovaCatalog } from "./kovaCatalog";

/** Kova's slash commands, as advertised by its live session. */
export const kovaCommandProvider: NativeCommandProvider = {
  async discover(context) {
    return context.sessionId
      ? (kovaSessionCommands(context.sessionId) ?? [])
      : [];
  },
  subscribe(context, onCommands) {
    const current = context.sessionId
      ? kovaSessionCommands(context.sessionId)
      : undefined;
    if (current) onCommands(current);
    return subscribeKovaCommands((threadId, commands) => {
      if (threadId === context.sessionId) onCommands(commands);
    });
  },
};

export const kovaAdapter: HarnessAdapter = {
  id: "kova",
  live: true,
  canSteer: false,
  commands: kovaCommandProvider,
  sendTurn: sendKovaTurn,
  compactContext: compactKovaContext,
  steerTurn: steerKovaTurn,
  cancelTurn: cancelKovaTurn,
  respondApproval: respondKovaApproval,
  stopSession: stopKovaSession,
  forgetSession: forgetKovaSession,
  bindSession: bindKovaSession,
  refreshCatalog: refreshKovaCatalog,
  async generateTitle({ sessionId }) {
    const title = await waitForKovaSessionTitle(sessionId);
    return title ? { title, workItem: null } : null;
  },
};

let registered = false;

export function ensureKovaRegistered(): void {
  if (registered) return;
  registerHarness(kovaAdapter);
  registered = true;
}
