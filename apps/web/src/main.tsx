import { createRoot } from "react-dom/client";
import { Studio } from "./pages/Studio";
import { Watch } from "./pages/Watch";
import { Program } from "./pages/Program";
import "./styles.css";
const path = location.pathname.replace(/\/+$/, "");
const isStudio = path === "/studio";
const isProgram = path === "/program";

createRoot(document.getElementById("root")!).render(
  isStudio ? <Studio /> : isProgram ? <Program /> : <Watch />,
);
