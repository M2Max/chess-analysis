import { useCallback, useSyncExternalStore } from "react";
import type { EngineKind } from "../engine/config";
import { resolveEngine } from "../engine/engine";
import {
  getEngineLoadSnapshot,
  subscribeEngineLoad,
  type EngineLoadSnapshot,
} from "../engine/preload";

/**
 * Live download progress of the engine the given settings resolve to (same
 * resolution rules as `getEngine`, so the bars always describe the build that
 * will actually run).
 */
export function useEngineLoad(kind: EngineKind, threadsSetting: number): EngineLoadSnapshot {
  const sel = resolveEngine(kind, threadsSetting, {
    hardwareConcurrency:
      typeof navigator !== "undefined" ? navigator.hardwareConcurrency : undefined,
    crossOriginIsolated:
      typeof crossOriginIsolated !== "undefined" ? crossOriginIsolated : false,
  });
  const key = `${sel.kind}:${sel.variant}`;

  const subscribe = useCallback(
    (onStoreChange: () => void) =>
      subscribeEngineLoad((changedKey) => {
        if (changedKey === key) onStoreChange();
      }, key),
    [key],
  );
  const getSnapshot = useCallback(
    () => getEngineLoadSnapshot(sel.kind, sel.variant),
    [sel.kind, sel.variant],
  );

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}