import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles/app.css";
import { StoreProvider } from "./state/store.js";
import { App } from "./App.js";

const el = document.getElementById("root");
if (!el) throw new Error("#root not found");

createRoot(el).render(
  <StrictMode>
    <StoreProvider>
      <App />
    </StoreProvider>
  </StrictMode>
);
