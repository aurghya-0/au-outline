import { useEffect } from "react";
import { markInteractive, markStartup } from "./startup";

export default function App() {
  useEffect(() => {
    markStartup("react_mounted");
    markInteractive();
  }, []);

  return (
    <div className="app">
      <aside className="sidebar" aria-label="Outlines">
        <h1>au-outline</h1>
        <p className="empty">No outlines yet</p>
      </aside>
      <main>
        <p className="empty">No outline open</p>
      </main>
      <footer className="status">M0 scaffold</footer>
    </div>
  );
}
