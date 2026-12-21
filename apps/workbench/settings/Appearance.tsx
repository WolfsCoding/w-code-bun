import { Check, Moon, Sun } from "lucide-react";
import type { State } from "../../../packages/protocol";
import type { SettingsController } from "./preferences";

function Wireframe({ light = false }: { light?: boolean }) {
  return (
    <span aria-hidden className={"pref-sample" + (light ? " light" : "")}>
      <i />
      <i />
      <i />
      <i />
      <i />
      <i />
      <i />
      <i />
      <i />
    </span>
  );
}
export function Appearance({ controller, state }: { controller: SettingsController; state: State }) {
  const { preferences, write } = controller;
  const installed = state.installed.includes("dark-2026");
  return (
    <>
      <section id="pref-mode" tabIndex={-1}>
        <div className="pref-heading">
          <h2>Color scheme</h2>
        </div>
        <div className="pref-schemes" aria-label="Appearance mode" role="group">
          {(["system", "light", "dark"] as const).map((mode) => (
            <button
              key={mode}
              aria-pressed={preferences.mode === mode}
              onClick={() => write("device", { mode })}
            >
              <span className="pref-frame">
                {mode !== "dark" && <Wireframe light />}
                {mode !== "light" && <Wireframe />}
              </span>
              {mode[0].toUpperCase() + mode.slice(1)}
            </button>
          ))}
        </div>
      </section>
      <section id="pref-darkTheme" tabIndex={-1}>
        <div className="pref-heading">
          <h2>Themes</h2>
        </div>
        <div className="pref-themes">
          {(["midnight", "light", "dark"] as const).map((theme) => {
            if (theme === "dark" && !installed) return null;
            const active = controller.theme === theme;
            return (
              <button key={theme} aria-pressed={active} onClick={() => controller.applyTheme(theme)}>
                <span className={"pref-swatches " + theme}>
                  <i />
                  <i />
                  <i />
                </span>
                <span>
                  {theme === "midnight"
                    ? "W Midnight"
                    : theme === "light"
                      ? "W Code Light"
                      : "Dark 2026"}
                </span>
                {active ? <Check /> : theme === "light" ? <Sun /> : <Moon />}
              </button>
            );
          })}
        </div>
      </section>
    </>
  );
}
