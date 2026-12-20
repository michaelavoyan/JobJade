/**
 * A field is what the candidate is searching for. It is more than a label: it
 * decides which titles are out of scope and what the scorer should optimise for.
 *
 * Adding a field means adding one entry here — the pipeline, the filter, the
 * prompt and the UI all read from this list.
 */
export interface Field {
  id: string;
  label: string;
  /** Titles that mean "not this field", whatever the track says. */
  excludeTitles: string[];
  /** One line handed to the scorer. */
  context: string;
}

export const FIELDS: Field[] = [
  {
    id: "it",
    label: "Hi-Tech & Software",
    excludeTitles: [
      "sales",
      "account executive",
      "business development",
      "recruiter",
      "talent acquisition",
      "marketing",
      "brand",
      "finance",
      "accountant",
      "bookkeeper",
      "controller",
      "legal",
      "procurement",
      "customer success",
      "technical support",
      "office manager",
      "graphic designer",
      "copywriter",
    ],
    context:
      "software and technology roles — engineering, platform, data, mobile, " +
      "devops, security, qa — including the managers who lead those teams",
  },
  {
    id: "product",
    label: "Product & Design",
    excludeTitles: [
      "software engineer",
      "backend engineer",
      "frontend engineer",
      "full stack",
      "devops",
      "site reliability",
      "data engineer",
      "data scientist",
      "qa engineer",
      "engineering manager",
      "solutions engineer",
      "account executive",
      "sales development",
      "recruiter",
      "talent acquisition",
      "marketing manager",
      "accountant",
      "financial analyst",
      "customer support",
    ],
    context:
      "product management, product design and user research — the people who " +
      "decide what to build and how it feels, not the engineers who build it",
  },
  {
    id: "sales",
    label: "Sales & Customer Success",
    excludeTitles: [
      "software engineer",
      "backend",
      "frontend",
      "devops",
      "data scientist",
      "qa engineer",
      "product manager",
      "product designer",
      "ux researcher",
      "accountant",
      "financial analyst",
      "controller",
      "recruiter",
      "marketing manager",
      "engineering manager",
    ],
    context:
      "quota-carrying and customer-facing revenue roles — account executives, " +
      "SDRs, customer success — not engineering, product or finance",
  },
  {
    id: "finance",
    label: "Finance & Accounting",
    excludeTitles: [
      "software engineer",
      "backend",
      "frontend",
      "devops",
      "data scientist",
      "qa engineer",
      "product manager",
      "product designer",
      "ux researcher",
      "account executive",
      "sales representative",
      "sales development",
      "customer success",
      "recruiter",
      "marketing manager",
      "engineering manager",
    ],
    context:
      "accounting, financial planning and analysis, and finance leadership — " +
      "the people who close the books, build the plan and own the numbers",
  },  {
    id: "data",
    label: "Data & Analytics",
    excludeTitles: ["sales", "account executive", "recruiter", "marketing", "finance", "accountant", "customer support", "office manager"],
    context: "data science, analytics, business intelligence, data engineering and the managers who lead those teams",
  },
  {
    id: "marketing",
    label: "Marketing & Communications",
    excludeTitles: ["software engineer", "backend", "frontend", "devops", "data scientist", "sales", "account executive", "accountant", "financial analyst", "recruiter", "engineering manager"],
    context: "marketing strategy, demand generation, content, communications, brand and product marketing",
  },
  {
    id: "support",
    label: "Customer Service & Support",
    excludeTitles: ["software engineer", "backend", "frontend", "devops", "data scientist", "product manager", "accountant", "financial analyst", "recruiter", "engineering manager", "account executive"],
    context: "customer support, technical support, service operations and customer success roles",
  },
  {
    id: "hr",
    label: "Human Resources & Recruiting",
    excludeTitles: ["software engineer", "backend", "frontend", "devops", "data scientist", "accountant", "financial analyst", "sales", "account executive", "marketing manager", "engineering manager"],
    context: "recruiting, talent acquisition, HR operations, people operations, compensation and learning",
  },
  {
    id: "operations",
    label: "Operations & Supply Chain",
    excludeTitles: ["software engineer", "backend", "frontend", "devops", "accountant", "financial analyst", "recruiter", "sales", "account executive", "marketing manager"],
    context: "business operations, supply chain, procurement, project management and process improvement",
  },
  {
    id: "legal",
    label: "Legal & Compliance",
    excludeTitles: ["software engineer", "backend", "frontend", "devops", "sales", "account executive", "recruiter", "marketing manager", "accountant", "engineering manager"],
    context: "legal counsel, compliance, regulatory affairs, contracts, privacy and intellectual property",
  },
  {
    id: "healthcare",
    label: "Healthcare & Life Sciences",
    excludeTitles: ["software engineer", "backend", "frontend", "devops", "sales", "account executive", "accountant", "marketing manager", "engineering manager"],
    context: "clinical care, nursing, allied health, healthcare administration, medical affairs and life sciences",
  },
  {
    id: "education",
    label: "Education & Training",
    excludeTitles: ["software engineer", "backend", "frontend", "devops", "sales", "account executive", "accountant", "recruiter", "engineering manager"],
    context: "teaching, instructional design, curriculum, training, student services and education administration",
  },
  {
    id: "trades",
    label: "Skilled Trades & Construction",
    excludeTitles: ["software engineer", "accountant", "sales", "account executive", "recruiter", "marketing manager", "engineering manager"],
    context: "electricians, plumbers, HVAC, construction, facilities, maintenance and skilled trades supervision",
  },
  {
    id: "manufacturing",
    label: "Manufacturing & Production",
    excludeTitles: ["software engineer", "accountant", "sales", "account executive", "recruiter", "marketing manager", "engineering manager"],
    context: "production, plant operations, quality, lean manufacturing, maintenance and manufacturing leadership",
  },
  {
    id: "logistics",
    label: "Logistics & Transportation",
    excludeTitles: ["software engineer", "accountant", "sales", "account executive", "recruiter", "marketing manager", "engineering manager"],
    context: "transportation, warehousing, fleet, dispatch, distribution and logistics leadership",
  },
  {
    id: "retail",
    label: "Retail & Hospitality",
    excludeTitles: ["software engineer", "accountant", "financial analyst", "recruiter", "engineering manager"],
    context: "store operations, merchandising, hospitality, food service, guest services and retail leadership",
  },
  {
    id: "public",
    label: "Public Sector & Nonprofit",
    excludeTitles: ["software engineer", "account executive", "accountant", "recruiter", "engineering manager"],
    context: "government, public administration, policy, nonprofit programs and community services",
  },
  {
    id: "creative",
    label: "Creative & Media",
    excludeTitles: ["software engineer", "backend", "frontend", "devops", "data scientist", "accountant", "financial analyst", "sales", "recruiter", "engineering manager"],
    context: "design, writing, editing, media production, journalism, visual arts and creative direction",
  },
  {
    id: "science",
    label: "Science & Research",
    excludeTitles: ["software engineer", "sales", "account executive", "accountant", "recruiter", "engineering manager"],
    context: "scientific research, laboratory operations, research and development and applied science",
  },
  {
    id: "admin",
    label: "Administrative & Office Support",
    excludeTitles: ["software engineer", "backend", "frontend", "devops", "accountant", "financial analyst", "sales", "recruiter", "engineering manager"],
    context: "administrative support, office management, executive assistance, reception and data entry",
  },
];

export const DEFAULT_FIELD = FIELDS[0].id;

export function fieldById(id: string | undefined): Field | undefined {
  return FIELDS.find((field) => field.id === (id ?? DEFAULT_FIELD));
}
