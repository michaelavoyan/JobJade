import type { DecisionMatchSegment } from "../../../shared/api.ts";

/** Render precomputed search evidence as plain text with matched runs marked. */
export function MatchedText({ segments }: { segments: readonly DecisionMatchSegment[] }) {
  return (
    <>
      {segments.map((segment, index) =>
        segment.matched ? (
          <mark key={index}>{segment.text}</mark>
        ) : (
          <span key={index}>{segment.text}</span>
        ),
      )}
    </>
  );
}
