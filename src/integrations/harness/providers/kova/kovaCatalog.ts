import { homeDir } from "../../../../platform/tauri/fs";
import {
  setHarnessModels,
  type AgentModel,
} from "../../../../features/sessions/model/models";
import { AcpClient } from "../../core/acp";
import {
  killChild,
  resolveKovaBinary,
  spawnChild,
  unwatchChild,
  watchChild,
} from "../../core/child";
import { sessionIdFromResult } from "../antigravity/antigravityProtocol";
import { KOVA_CLIENT_CAPABILITIES, kovaModelsFromSessionNew } from "./kovaProtocol";

const PROBE_ID = "monocode-kova-probe";
const DISCOVERY_TIMEOUT_MS = 60_000;
const REQUEST_TIMEOUT_MS = 30_000;

let inflight: Promise<void> | null = null;
let lastProbe = 0;

export function refreshKovaCatalog(): Promise<void> {
  if (inflight) return inflight;
  // With no Kova models configured, discovery returns nothing and the
  // catalog never becomes live. Do not spawn a worker on every render.
  if (Date.now() - lastProbe < 60_000) return Promise.resolve();
  lastProbe = Date.now();
  inflight = discoverKovaModels()
    .then((models) => {
      if (models.length > 0) setHarnessModels("kova", models);
    })
    .catch((error: unknown) => {
      console.debug("[monocode] kova catalog", error);
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

export async function discoverKovaModels(
  workingDirectory?: string,
): Promise<AgentModel[]> {
  const { path } = await resolveKovaBinary();
  const cwd = workingDirectory ?? (await homeDir());
  const probeId = `${PROBE_ID}-${crypto.randomUUID()}`;
  const acp = new AcpClient(probeId, {
    onRequest: (id, method) => {
      void acp
        .respondError(id, { code: -32601, message: `Method not found: ${method}` })
        .catch(() => undefined);
    },
  });

  const stop = async () => {
    acp.close();
    unwatchChild(probeId);
    await killChild(probeId).catch(() => undefined);
  };

  watchChild(
    probeId,
    (line) => acp.pushLine(line),
    () => acp.close(new Error("Kova catalog probe exited")),
  );

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      (async () => {
        await spawnChild(probeId, path, ["--acp"], cwd, undefined, "kova");
        await acp.request(
          "initialize",
          {
            protocolVersion: 1,
            clientCapabilities: KOVA_CLIENT_CAPABILITIES,
            clientInfo: { name: "monocode", version: "0.1.0" },
          },
          REQUEST_TIMEOUT_MS,
        );
        const created = await acp.request<unknown>(
          "session/new",
          { cwd, mcpServers: [] },
          REQUEST_TIMEOUT_MS,
        );
        const sessionId = sessionIdFromResult(created);
        if (sessionId) {
          // The probe conversation is throwaway. Kova advertises close, so it
          // does not pile up empty sessions in the shared data directory.
          await acp
            .request("session/close", { sessionId }, REQUEST_TIMEOUT_MS)
            .catch(() => undefined);
        }
        return kovaModelsFromSessionNew(created);
      })(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("Kova model discovery timed out")),
          DISCOVERY_TIMEOUT_MS,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
    await stop();
  }
}
