// Author names, turned into the forms reference managers read.
//
// SHARED LOGIC: mirrored in the ReviewSeed website (index.html); pinned by
// `nameCases` in tests/fixtures/export-parity.json.
//
// A record keeps each name as its database writes it, because that is the form
// the database's own author search takes and the form a result card shows:
//   PubMed, PMC         "Doe JA", "Jack CR Jr", and whole group names
//   ERIC                "Smith, Jane" on some records, "Jane Smith" on others
//   ClinicalTrials.gov  "Jane Smith, MD, PhD", or an office ("GSK Clinical Trials")
// RIS and BibTeX want "Last, First". Without the comma BibTeX takes the LAST
// word as the surname, so "Doe JA" became a person called JA.
import type { Source } from "./types.js";

export interface CiteName {
  /** Surname; or the whole name of a group, or of someone with one name. */
  family: string;
  given: string;
  suffix: string;
}

/** Ends a list that was shortened; it is not an author. */
export const ET_AL = "et al.";
export const isEtAl = (name: string): boolean => /^et al\.?$/i.test(String(name ?? "").trim());

// Words that mark a group or an office. Whole words only: "Studyvin" is a person.
const GROUP_WORDS = /(?:^|[^\p{L}])(?:groups?|consorti(?:um|a)|collaborat(?:ions?|ives?|ors?)|investigators|network|committee|council|teams?|task ?force|working party|initiative|alliance|societ(?:y|ies)|association|foundation|federation|organi[sz]ations?|commission|agency|ministry|department|division|institut(?:e|es|ion)?|universit(?:y|ies)|hospitals?|cent(?:er|re|ers|res)|program(?:me)?|project|registry|databases?|stud(?:y|ies)|trials?|clinical|director|contact|inc|ltd|llc|gmbh|pharma\p{L}*)(?!\p{L})/iu;

/** Whether a name is a group's or an office's, not a person's. */
export function isGroupName(name: string): boolean {
  return GROUP_WORDS.test(name) || /[&(@]|\d{2}/.test(name);
}

const SUFFIX = "Jr\\.?|Sr\\.?|2nd|3rd|4th|II|III|IV";
// PubMed gives up to five initials ("DPMSM"); elsewhere a capitalised last word
// is more often a surname in capitals ("Oriane MARTINEZ"), so three at most.
const INITIALS_LAST = new RegExp(`^(.+?) ([\\p{Lu}-]{1,5})(?: (${SUFFIX}))?$`, "u");
const SUFFIX_LAST = new RegExp(`^(.+ .+?),? (${SUFFIX})$`, "u");
// Lower-case words that belong to a surname: "van Gogh", "de la Cruz"
const PARTICLES = new Set(["van", "von", "der", "den", "de", "del", "della", "di", "da", "das", "do", "dos", "du", "la", "le", "ter", "ten", "bin", "ibn", "al", "el", "y"]);

/** One name in parts, read the way its database writes names. */
export function citeName(name: string, source?: Source): CiteName {
  let s = String(name ?? "").replace(/\s+/g, " ").trim();
  const whole = (family: string): CiteName => ({ family, given: "", suffix: "" });
  // ERIC writes some accented letters as codes: "Nu&#x00F1;ez"
  s = s.replace(/&#x([\dA-F]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)));

  if (source === "trials") {
    // Degrees and job titles follow the comma here, never a first name. They
    // go first, or "Jane Smith, Director" would pass for an office.
    const [head, ...tail] = s.split(",");
    if (/\S \S/.test(head) && !/\b(?:inc|ltd|llc|clinical)\b/i.test(tail.join(","))) s = head.trim();
  }
  if (isGroupName(s)) return whole(s);

  if (source === "trials") {
    s = s.replace(/^(?:(?:dr|prof|professor)\b\.? ?)+/i, "");
    s = s.replace(/^(.+ .+?)(?: (?:M\.?D\.?|Ph\.?D\.?|MPH|MBBS|PharmD))+$/i, "$1");
  }
  if (source === "eric") s = s.replace(/,? Eds?\.$/, "");

  if (s.includes(",")) {
    const [family, given = "", ...rest] = s.split(",").map(p => p.trim());
    return { family, given, suffix: rest.filter(Boolean).join(" ") };
  }

  const firstLast = source === "eric" || source === "trials";
  const jr = firstLast ? s.match(SUFFIX_LAST) : null;
  const m = jr ? null : s.match(INITIALS_LAST);
  if (m && (!firstLast || m[2].length <= 3)) return { family: m[1], given: m[2], suffix: m[3] ?? "" };
  // PubMed and PMC end every person's name with initials, so anything else is
  // a group without a telltale word, or a single name
  if (!firstLast) return whole(s);

  const words = (jr ? jr[1] : s).split(" ");
  if (words.length < 2) return whole(s);
  // The surname is the last word, with any particles before it. A judgement:
  // it is wrong for a surname of two words ("García Lorca").
  let at = words.length - 1;
  while (at > 1 && PARTICLES.has(words[at - 1])) at--;
  return { family: words.slice(at).join(" "), given: words.slice(0, at).join(" "), suffix: jr ? jr[2] : "" };
}

/** "Doe, JA" or "Jack, CR, Jr": the order RIS asks for. */
export function risName(name: string, source?: Source): string {
  const n = citeName(name, source);
  return [n.family, n.given, n.suffix].filter(Boolean).join(", ");
}

/**
 * "Doe, JA" or "Jack, Jr, CR": the order BibTeX asks for. A name kept whole is
 * braced, or BibTeX would split a group into a first and last name, and into
 * two authors at any "and". `escape` makes the text safe for TeX.
 */
export function bibtexName(name: string, source: Source | undefined, escape: (s: string) => string): string {
  if (isEtAl(name)) return "others";  // BibTeX's own word for "et al."
  const n = citeName(name, source);
  if (!n.given) return /\s/.test(n.family) ? `{${escape(n.family)}}` : escape(n.family);
  return [n.family, n.suffix, n.given].filter(Boolean).map(escape).join(", ");
}

/**
 * The PubMed and PMC field an author search needs: [au] holds people only, and
 * finds nothing for a group, which is in [cn] (Author - Corporate).
 */
export const authorField = (name: string): "au" | "cn" => (isGroupName(name) ? "cn" : "au");
