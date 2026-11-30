import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "pretendard/dist/web/variable/pretendardvariable-dynamic-subset.css";
import "../styles.css";
import { ManualReflectionRecord } from "./ManualReflectionRecord";

createRoot(document.getElementById("root")!).render(<StrictMode>
  <ManualReflectionRecord seq={new URLSearchParams(location.search).get("seq")} />
</StrictMode>);
