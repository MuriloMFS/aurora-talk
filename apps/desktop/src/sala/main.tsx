import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource-variable/inter";
import "@aurora/ui/tokens.css";
import "../app.css";
import "../ui.css";
import "./sala.css";
import { SalaApp } from "./SalaApp";

const root = document.getElementById("root");
if (!root) throw new Error("Elemento #root ausente em sala.html");

createRoot(root).render(
  <StrictMode>
    <SalaApp />
  </StrictMode>,
);
