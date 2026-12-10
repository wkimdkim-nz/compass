/**
 * The "not financial advice" framing (ADR 0006), in the one place it is worded. The footnote sits
 * directly under the calculator's output rows; the footer closes every page; the AI wording sits
 * beside an AI model's answer (ADR 0006, amended by ADR 0012).
 */
export function Disclaimer({ as }: { as: "footnote" | "footer" | "ai" }) {
  if (as === "ai") {
    return (
      <p role="note" className="footnote">
        <b>Written by an AI model.</b> It can be wrong or out of date, and it is not investment advice. Nothing in
        your form changes until you accept.
      </p>
    );
  }
  if (as === "footnote") {
    return (
      <p role="note" className="footnote">
        <b>Hypothetical.</b> These figures follow from the assumptions above, which you chose. They are not a
        prediction and not investment advice.
      </p>
    );
  }
  return (
    <p>
      Compass projections are hypothetical, follow from assumptions the user chooses, and are for education only. They
      are not investment advice.
    </p>
  );
}
