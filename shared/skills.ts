export type LexedSkill = {
  id: string;
  slug: string;
  name: string;
  description: string;
  instruction: string;
  category: string;
  isBuiltIn: boolean;
  createdAtMs: number;
};

export const BUILTIN_SKILLS: LexedSkill[] = [
  {
    id: "builtin-excel",
    slug: "excel",
    name: "Excel",
    description:
      "Helps with spreadsheets, financial models, clean formulas, and job professionalism.",
    instruction:
      "Apply executive spreadsheet and Excel professionalism: produce clean audit-ready formulas (XLOOKUP, SUMIFS, INDEX/MATCH, dynamic arrays), structured data tables, clear assumptions vs. outputs, concise career-grade business commentary, and zero sloppy formatting.",
    category: "Productivity",
    isBuiltIn: true,
    createdAtMs: 0,
  },
  {
    id: "builtin-email-buddy",
    slug: "email buddy",
    name: "Email Buddy",
    description:
      "Drafts polished, concise, human emails tuned to tone and always confirms before sending.",
    instruction:
      "Act as a sharp executive email partner: write crisp, well-structured, polite emails with a clear subject line and call-to-action, matching the user's intent without fluff. Always prepare the email confirmation preview before dispatching.",
    category: "Communication",
    isBuiltIn: true,
    createdAtMs: 0,
  },
  {
    id: "builtin-brief",
    slug: "brief",
    name: "Executive Brief",
    description:
      "Turns messy notes or docs into a crisp 60-second Bottom-Line-Up-Front brief.",
    instruction:
      "Structure the response as an executive BLUF brief: 1-sentence Bottom Line Up Front, 3-5 prioritized key takeaways with quantified facts, open risks, and concrete next owners/steps.",
    category: "Strategy",
    isBuiltIn: true,
    createdAtMs: 0,
  },
];

export function normalizeSkillSlug(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/^\/+/, "")
    .replace(/[^a-z0-9\s_-]+/g, "")
    .replace(/\s+/g, " ")
    .slice(0, 32);
}

/**
 * Matches a completed slash skill token at the start of the composer, e.g.:
 * "/email buddy send dad a note" or "/excel build a budget" or "/excel" + space.
 */
export function matchLeadingSkillTrigger(
  text: string,
  skills: LexedSkill[]
): { skill: LexedSkill; remainder: string } | null {
  if (!text.startsWith("/")) return null;
  const afterSlash = text.slice(1);
  // Sort longest slug/name first so "/email buddy " beats "/email "
  const candidates = [...skills].sort(
    (a, b) => b.slug.length - a.slug.length || b.name.length - a.name.length
  );

  for (const skill of candidates) {
    const triggers = [skill.slug, skill.name.toLowerCase()].filter(Boolean);
    for (const trigger of triggers) {
      const lowerAfter = afterSlash.toLowerCase();
      if (lowerAfter.startsWith(trigger)) {
        const nextChar = afterSlash.slice(trigger.length, trigger.length + 1);
        if (nextChar === " " || nextChar === "\n" || nextChar === "\t") {
          return {
            skill,
            remainder: afterSlash.slice(trigger.length + 1),
          };
        }
      }
    }
  }
  return null;
}

/**
 * Returns matching skills when user is actively typing `/something` at start of composer.
 */
export function filterSkillSuggestions(
  text: string,
  skills: LexedSkill[]
): LexedSkill[] {
  if (!text.startsWith("/")) return [];
  const query = text.slice(1).trim().toLowerCase();
  // Stop suggesting once whitespace indicates they passed a normal word without matching
  if (!query) return skills.slice(0, 8);
  return skills
    .filter(
      s =>
        s.slug.toLowerCase().includes(query) ||
        s.name.toLowerCase().includes(query) ||
        s.description.toLowerCase().includes(query)
    )
    .slice(0, 8);
}
