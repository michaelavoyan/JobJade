import { GuideContent } from "../Guide.tsx";

/** The guide shown on the pre-CV page; the popup carries the same content. */
export function HowItWorks() {
  return (
    <section className="guide-inline" aria-labelledby="guide-inline-title">
      <GuideContent titleId="guide-inline-title" />
    </section>
  );
}
