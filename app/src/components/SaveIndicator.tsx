/**
 * Whether the last change actually reached the server.
 *
 * LocalStorage never had to admit anything: a write either happened or threw, in the
 * same tick, on the same machine. A central store can be saving, saved, refused, or
 * lost to another operator — and the requirement is explicit that the UI must
 * distinguish those and must never claim a decision was saved when it was not.
 *
 * So this is deliberately not a toast that fades. `failed` and `conflict` STAY on
 * screen until the next successful write, because the operator has to know that the
 * number they are looking at is not the number the warehouse will receive.
 *
 * It uses `useOptionalAuth`, so the dashboard still mounts with no
 * `<AuthProvider>` above it — which is the local-only case, and the case every
 * existing render test exercises.
 */
import { useEffect, useState } from "react";
import { lastSaveStatus, onSaveStatus, STORAGE_MODE } from "../state/store.js";
import type { SaveStatus } from "../storage/api-adapter.js";
import { useOptionalAuth } from "../auth/AuthProvider.js";

export function SaveIndicator() {
  const auth = useOptionalAuth();
  const [status, setStatus] = useState<SaveStatus | null>(lastSaveStatus());

  useEffect(() => onSaveStatus(setStatus), []);

  // Local-only mode is already announced by RequireStaff's banner; repeating the
  // whole explanation on every write would be noise, but the badge stays so the
  // mode is never a guess.
  if (STORAGE_MODE === "local") {
    return (
      <span
        className="savebar savebar-saving"
        title="Decisions are saved in this browser only. Other staff cannot see them."
      >
        local only
      </span>
    );
  }

  const who = auth?.profile ? `${auth.profile.displayName} · ${auth.profile.role}` : "";
  const signOut = auth ? (
    <button className="btn-clear" onClick={() => void auth.signOut()}>
      Sign out
    </button>
  ) : null;

  // A successful save is the quiet case; nothing-yet is quieter still.
  if (!status || status.state === "saved") {
    return (
      <>
        {who && (
          <span className="savebar savebar-saved" title={auth?.profile?.email}>
            {who}
          </span>
        )}
        {signOut}
      </>
    );
  }

  const label =
    status.state === "saving"
      ? "saving…"
      : status.state === "conflict"
        ? "NOT SAVED — changed by someone else"
        : "NOT SAVED";

  return (
    <>
      <span
        className={`savebar savebar-${status.state}`}
        role={status.state === "saving" ? undefined : "alert"}
        title={status.message ?? ""}
      >
        {label}
      </span>
      {status.message && status.state !== "saving" && (
        <span className="muted" style={{ fontSize: "0.75rem", maxWidth: 320 }}>
          {status.message}
        </span>
      )}
      {who && <span className="savebar savebar-saved">{who}</span>}
      {signOut}
    </>
  );
}
