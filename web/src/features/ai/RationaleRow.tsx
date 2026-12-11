import { BLANK } from "../projection/figures";
import { sourceLink } from "./sources";
import { proposedPrint, type ProposedFigure } from "./suggestion";

const BASIS: Record<ProposedFigure["basis"], string> = {
  sourced: "sourced, from the pages linked below",
  filedFigures: "the filed figures",
  generalKnowledge: "the model's general knowledge, which may be out of date",
};

type Props = {
  id: string;
  /** The figure's name on the page: "Bull revenue growth". */
  name: string;
  figure: ProposedFigure;
  /** The user's own figure, as the field holds it. */
  yours: string;
  notUsed: boolean;
  columns: number;
  onClose: () => void;
};

/** A proposed figure's Rationale, its Basis and its sources, in a row beneath the figure's own. */
export function RationaleRow({ id, name, figure, yours, notUsed, columns, onClose }: Props) {
  return (
    <tr className="ai-rationale-row">
      <td colSpan={columns}>
        <div id={id} role="region" aria-label={`Rationale, ${name}`} className="ai-rationale">
          <p>
            <b>{name}</b>
          </p>
          <p className="note">
            Yours {yours.trim() || BLANK} · AI {proposedPrint(figure)}
          </p>
          {notUsed && <p className="note">Not used while this Scenario is on P/S: the calculator works from revenue alone.</p>}
          <p className="mt-2">{figure.rationale}</p>
          <p className="note mt-2">Basis: {BASIS[figure.basis]}</p>
          {figure.sources.length > 0 && (
            <ul aria-label="Sources" className="ai-sources">
              {figure.sources.map((url) => {
                const { href, text } = sourceLink(url);
                return (
                  <li key={url}>
                    <a href={href} target="_blank" rel="noopener noreferrer">
                      {text}
                    </a>
                  </li>
                );
              })}
            </ul>
          )}
          <button type="button" className="link ai-rationale-close" onClick={onClose}>
            Close
          </button>
        </div>
      </td>
    </tr>
  );
}
