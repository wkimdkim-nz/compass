// PROTOTYPE — throwaway (branch prototype/issue-124-ai-suggestion). Not for main.
// Question (issue 124): what should the AI Suggestion and Review look like on the calculator? Variants: ?variant=A|B|C.
// Three variants on the real calculator form, on canned answers. Without ?variant= nothing here renders.

import type { ReactNode } from "react";
import { PrototypeSwitcher, useParamKey } from "../../app/PrototypeSwitcher";
import { useVariantAPrototype } from "./AiSuggestionVariantAPrototype";
import { VariantBPrototype } from "./AiSuggestionVariantBPrototype";
import { VariantCPrototype } from "./AiSuggestionVariantCPrototype";
import type { ScenarioName } from "./projectionApi";
import type { ProjectionForm, ScenarioField, ScenarioForm } from "./projectionForm";
import { PROTO_STATES, useAiRequestPrototype, type ProtoState } from "./useAiRequestPrototype";

const VARIANTS = [
  { key: "A", name: "Pencil marks in the table" },
  { key: "B", name: "Bottom sheet" },
  { key: "C", name: "Step through the reasons" },
];

/** Where in `CalculatorForm` a variant may put something. Each variant fills only the places it uses. */
export type AiSlots = {
  /** Under the Assumptions caption, above the table. */
  underCaption?: ReactNode;
  /** In an assumption's cell, under its input. */
  cell?: (name: ScenarioName, field: ScenarioField) => ReactNode;
  /** A table row after an assumption's row. */
  afterRow?: (field: ScenarioField) => ReactNode;
  /** A table row between the assumptions and the output rows. */
  beforeOutputs?: ReactNode;
  /** After the Assumptions section and its disclaimer, before Save. */
  afterAssumptions?: ReactNode;
  /** At the end of the form. */
  end?: ReactNode;
};

type Options = {
  form: ProjectionForm;
  /** The Ticker lookup resolved this Company. */
  eligible: boolean;
  /** Writes Scenarios into the form the way typing does. */
  apply: (scenarios: Partial<Record<ScenarioName, ScenarioForm>>) => void;
};

export function useAiSuggestionPrototype({ form, eligible, apply }: Options): AiSlots | null {
  const variant = useParamKey("variant", VARIANTS);
  const protoState = (useParamKey("state", PROTO_STATES) ?? "normal") as ProtoState;
  const ai = useAiRequestPrototype({ protoState, eligible, form, apply });
  const a = useVariantAPrototype(ai);

  if (!variant) return null;
  const switcher = <PrototypeSwitcher variants={VARIANTS} states={PROTO_STATES} placement="top" />;
  if (variant === "A") return { ...a, end: switcher };
  if (variant === "B") {
    return {
      end: (
        <>
          <VariantBPrototype ai={ai} />
          {switcher}
        </>
      ),
    };
  }
  return { afterAssumptions: <VariantCPrototype ai={ai} />, end: switcher };
}
