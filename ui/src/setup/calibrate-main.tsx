import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "pretendard/dist/web/variable/pretendardvariable-dynamic-subset.css";
import "../styles.css";
import { CalibrateApp } from "./CalibrateApp";

createRoot(document.getElementById("root")!).render(<StrictMode><CalibrateApp /></StrictMode>);
