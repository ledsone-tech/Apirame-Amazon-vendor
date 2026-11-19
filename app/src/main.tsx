import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles/app.css";
import { StoreProvider } from "./state/store.js";
import { AuthProvider, RequireStaff } from "./auth/AuthProvider.js";
import { App } from "./App.js";

const el = document.getElementById("root");
if (!el) throw new Error("#root not found");

/**
 * `AuthProvider` sits OUTSIDE `StoreProvider`, and `RequireStaff` between them, on
 * purpose: the store's first action is to load a batch, a mapping sheet and a set of
 * decisions. Mounting it before the operator is known would fire those reads as an
 * unauthenticated caller, which row level security answers with zero rows — and an
 * empty dashboard is indistinguishable from a PO with nothing in it.
 *
 * So nothing in the store mounts until there is an approved session. In local-only
 * mode (no Supabase configuration) `RequireStaff` passes straight through and says
 * so on screen.
 */
createRoot(el).render(
  <StrictMode>
    <AuthProvider>
      <RequireStaff>
        <StoreProvider>
          <App />
        </StoreProvider>
      </RequireStaff>
    </AuthProvider>
  </StrictMode>
);
