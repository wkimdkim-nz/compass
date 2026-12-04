// PROTOTYPE — throwaway (branch prototype/issue-124-ai-suggestion). Not for main.
// The floating switcher of the phase2-ui round, with a second control for the state a variant is shown in.
import { useEffect } from "react";
import { useSearchParams } from "react-router";

type Option = { key: string; name: string };

/** The key `param` names, or null when it names none of them. */
export function useParamKey(param: string, options: readonly Option[]): string | null {
  const [params] = useSearchParams();
  const value = params.get(param);
  return options.some((option) => option.key === value) ? value : null;
}

type Props = {
  variants: readonly Option[];
  /** Prototype-only states (?state=): failures, limits, anything the variants must be seen in. */
  states?: readonly Option[];
  /** Top when a variant under test owns the window's foot. */
  placement?: "top" | "bottom";
};

/** Floating pill that cycles ?variant= with the arrows (buttons or ← →). Dev builds only. */
export function PrototypeSwitcher({ variants, states, placement = "bottom" }: Props) {
  const [params, setParams] = useSearchParams();
  const current = useParamKey("variant", variants) ?? variants[0].key;
  const state = useParamKey("state", states ?? []) ?? states?.[0]?.key;
  const at = variants.findIndex((variant) => variant.key === current);

  const set = (param: string, value: string) => {
    const next = new URLSearchParams(params);
    next.set(param, value);
    setParams(next, { replace: true });
  };
  const go = (step: number) => set("variant", variants[(at + step + variants.length) % variants.length].key);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest("input, textarea, select, [contenteditable]")) return;
      if (e.key === "ArrowLeft") go(-1);
      if (e.key === "ArrowRight") go(1);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  });

  if (import.meta.env.PROD) return null;
  return (
    <div
      style={{
        position: "fixed",
        [placement]: 8,
        left: "50%",
        transform: "translateX(-50%)",
        width: "max-content",
        maxWidth: "calc(100vw - 16px)",
        // System colours, inverted: off the design on purpose, and tokens.test.ts allows no hard-coded colour.
        background: "CanvasText",
        color: "Canvas",
        borderRadius: 16,
        padding: "6px 10px",
        display: "flex",
        flexWrap: "wrap",
        justifyContent: "center",
        gap: "4px 12px",
        alignItems: "center",
        boxShadow: "0 4px 16px GrayText",
        fontFamily: "system-ui, sans-serif",
        fontSize: 13,
        zIndex: 1000,
      }}
    >
      <span style={{ display: "flex", gap: 8, alignItems: "center" }}>
        <button type="button" onClick={() => go(-1)} style={{ color: "inherit", padding: "0 6px" }} aria-label="Previous variant">
          ←
        </button>
        <span>
          <b>{current}</b> ({variants[at].name})
        </span>
        <button type="button" onClick={() => go(1)} style={{ color: "inherit", padding: "0 6px" }} aria-label="Next variant">
          →
        </button>
      </span>
      {states && (
        <label style={{ display: "flex", gap: 6, alignItems: "center" }}>
          state
          <select
            value={state}
            onChange={(e) => set("state", e.target.value)}
            style={{ background: "Canvas", color: "CanvasText", border: "1px solid GrayText", borderRadius: 4, padding: "2px 4px", fontSize: 13 }}
          >
            {states.map((option) => (
              <option key={option.key} value={option.key}>
                {option.name}
              </option>
            ))}
          </select>
        </label>
      )}
    </div>
  );
}
