import { useEffect } from "react";
import { useBroadcastUnsavedForm } from "./useUnsavedTabChanges";

type BeforeUnloadTarget = Pick<Window, "addEventListener" | "removeEventListener">;

/** Installs a browser exit prompt only while the supplied form state is dirty. */
export function registerBeforeUnloadGuard(target: BeforeUnloadTarget, isDirty: boolean) {
  if (!isDirty) return () => {};
  const handleBeforeUnload = (event: BeforeUnloadEvent) => {
    event.preventDefault();
    event.returnValue = "";
  };
  target.addEventListener("beforeunload", handleBeforeUnload);
  return () => target.removeEventListener("beforeunload", handleBeforeUnload);
}

export function useBeforeUnloadGuard(isDirty: boolean) {
  useBroadcastUnsavedForm(isDirty);
  useEffect(() => registerBeforeUnloadGuard(window, isDirty), [isDirty]);
}
