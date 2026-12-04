// PROTOTYPE — throwaway (branch prototype/issue-124-ai-suggestion). Not for main.
// Question (issue 124): what should the AI Suggestion and Review look like on the calculator? Variants: ?variant=A|B|C.
// This file: the small leaves the three variants share. No layout lives here.

import type { ReactNode } from "react";
import { KIND_TITLE, type RequestKind, type Source } from "./aiSuggestionCannedPrototype";
import type { AiPrototype } from "./useAiRequestPrototype";

type AskProps = {
  ai: AiPrototype;
  kind: RequestKind;
  className: string;
  /** The id of the line that says why the button is unavailable. */
  reasonId?: string;
  children?: ReactNode;
};

/**
 * Suggest or Review. Unavailable is `aria-disabled`, not `disabled`: the button keeps the focus
 * it was pressed with while the answer streams, and a screen reader can still reach the reason.
 */
export function AskButtonPrototype({ ai, kind, className, reasonId, children }: AskProps) {
  const off = ai.busy || ai.unavailable !== null;
  return (
    <button
      type="button"
      className={`${className}${off ? " cursor-default opacity-60" : ""}`}
      aria-disabled={off}
      aria-describedby={ai.unavailable ? reasonId : undefined}
      onClick={() => ai.start(kind)}
    >
      {children ?? (kind === "suggestion" ? "Suggest" : "Review")}
    </button>
  );
}

/** What is running or shown, for a heading: "AI Suggestion", "AI Review". */
export const aiTitle = (kind: RequestKind) => `AI ${KIND_TITLE[kind]}`;

/**
 * The prose as it arrives. Each finished sentence is its own element, so a polite live region
 * reads it once when it lands and is not re-read as the sentence after it grows.
 */
export function StreamedProsePrototype({ text, streaming, className = "" }: { text: string; streaming: boolean; className?: string }) {
  const paragraphs = text.split(/\n\n+/).filter((paragraph) => paragraph.trim() !== "");
  return (
    <div role="log" aria-live="polite" aria-relevant="additions" aria-busy={streaming} className={className}>
      {paragraphs.length === 0 && streaming && <p className="note">Reading the filings and the latest earnings release…</p>}
      {paragraphs.map((paragraph, at) => {
        const sentences = paragraph.trim().split(/(?<=[.!?])\s+/);
        const growing = streaming && at === paragraphs.length - 1;
        return (
          <p key={at} className={at > 0 ? "mt-2" : undefined}>
            {sentences.map((sentence, i) => {
              const unfinished = growing && i === sentences.length - 1 && !/[.!?]$/.test(sentence);
              return unfinished ? (
                <span key={`growing-${i}`} aria-hidden="true">
                  {sentence}
                  <span className="text-pencil"> ▍</span>
                </span>
              ) : (
                <span key={i}>{sentence} </span>
              );
            })}
          </p>
        );
      })}
    </div>
  );
}

/** A Rationale's sources. None is said as plainly as some. */
export function SourcesPrototype({ sources }: { sources: Source[] }) {
  if (sources.length === 0) {
    return (
      <p className="mt-1 text-xs">
        <b className="border border-ink px-1 font-medium">No source found</b> <span className="text-ink-2">General knowledge; may be out of date.</span>
      </p>
    );
  }
  return (
    <ul className="mt-1 text-xs" aria-label="Sources">
      {sources.map((source) => (
        <li key={source.url} className="py-1">
          <a href={source.url} target="_blank" rel="noreferrer">
            {source.label}
          </a>
        </li>
      ))}
    </ul>
  );
}

/** ADR 0006 as amended: the third wording, for AI output. */
export function AiDisclaimerPrototype({ className = "" }: { className?: string }) {
  return (
    <p role="note" className={`footnote ${className}`}>
      <b>Written by an AI model.</b> It can be wrong or out of date, and it is not investment advice. Check the sources before you
      accept a figure.
    </p>
  );
}
