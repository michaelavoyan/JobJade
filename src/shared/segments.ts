/**
 * Company segments shared by the CV planner, the aggregation catalog and the
 * signed company index.
 *
 * A segment is a broad industry the employer operates in. It is deliberately
 * separate from the candidate's field (the kind of work): a finance manager
 * works in the finance function at any company, while a software engineer may
 * target the tech or healthcare segment.
 */
export interface Segment {
  id: string;
  label: string;
  /** One line handed to the planner and the board classifier. */
  context: string;
}

export const SEGMENTS: Segment[] = [
  { id: "tech", label: "Technology & Software", context: "software, internet, hardware, IT services, cybersecurity and technology companies" },
  { id: "food", label: "Food & Beverage", context: "restaurants, food production, groceries, catering and beverage companies" },
  { id: "hospitality", label: "Hospitality & Tourism", context: "hotels, travel, tourism, leisure and event companies" },
  { id: "healthcare", label: "Healthcare & Life Sciences", context: "hospitals, clinics, health services, pharma, biotech and medical devices" },
  { id: "finance", label: "Finance & Insurance", context: "banks, insurance, fintech, investment, credit and accounting firms" },
  { id: "retail", label: "Retail & E-commerce", context: "stores, marketplaces, e-commerce, consumer goods and wholesale retail" },
  { id: "manufacturing", label: "Manufacturing & Industry", context: "factories, industrial production, electronics, machinery and chemicals" },
  { id: "construction", label: "Construction & Real Estate", context: "construction, contracting, engineering works, property and real estate" },
  { id: "education", label: "Education & Training", context: "schools, universities, colleges, edtech and training providers" },
  { id: "public", label: "Government & Public Sector", context: "government, municipalities, agencies, defense and public institutions" },
  { id: "logistics", label: "Logistics & Transport", context: "shipping, delivery, freight, transport, airlines and warehousing" },
  { id: "media", label: "Media & Creative", context: "media, publishing, advertising, entertainment, design, gaming and creative studios" },
  { id: "energy", label: "Energy & Utilities", context: "energy, electricity, oil and gas, water, renewables and utilities" },
  { id: "services", label: "Professional & Business Services", context: "consulting, legal, staffing, outsourcing, marketing agencies and business services" },
  { id: "agriculture", label: "Agriculture & Environment", context: "farming, agritech, food growing, environment and sustainability" },
  { id: "nonprofit", label: "Nonprofit & Community", context: "nonprofits, NGOs, foundations, community organizations and associations" },
];

export const SEGMENT_IDS: readonly string[] = SEGMENTS.map((segment) => segment.id);

/** Clean a model or index value against the known taxonomy. */
export function normalizeSegmentIds(
  value: unknown,
  max = 3,
  allowed: readonly string[] = SEGMENT_IDS,
): string[] {
  if (!Array.isArray(value)) return [];
  const allowedSet = new Set(allowed);
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const id = item.trim().toLowerCase();
    if (!allowedSet.has(id) || out.includes(id)) continue;
    out.push(id);
    if (out.length >= Math.max(1, max)) break;
  }
  return out;
}

/**
 * Boards to collect for the plan's target segments.
 *
 * Empty selection means all industries (cross-industry professions). Boards
 * without segments are kept because excluding an unclassified board would hide
 * employers we could not label yet. When no classified board matches the plan,
 * the whole directory is the fallback instead of an empty result.
 */
export function boardsForSegments<T extends { segments?: string[] }>(
  boards: readonly T[],
  selected: readonly string[],
): T[] {
  if (!selected.length) return [...boards];
  const wanted = new Set(selected);
  const classified = boards.filter((board) => (board.segments ?? []).length > 0);
  if (!classified.length) return [...boards];
  const matched = classified.filter((board) =>
    (board.segments ?? []).some((segment) => wanted.has(segment)),
  );
  if (!matched.length) return [...boards];
  const unclassified = boards.filter((board) => (board.segments ?? []).length === 0);
  return [...matched, ...unclassified];
}
