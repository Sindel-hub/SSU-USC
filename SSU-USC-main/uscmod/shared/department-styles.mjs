import { CHART_COLORS } from "./chart-colors.mjs";

// Match the stored college names, abbreviations and equivalent slug identifiers.
const DEPARTMENT_STYLES = [
  {
    abbreviation: "CAS",
    color: CHART_COLORS.blue,
    aliases: ["CAS", "College of Arts and Sciences", "Arts and Sciences"],
  },
  {
    abbreviation: "CONHS",
    color: CHART_COLORS.violet,
    aliases: [
      "CONHS",
      "CON",
      "College of Nursing and Health Sciences",
      "Nursing and Health Sciences",
    ],
  },
  {
    abbreviation: "COENG",
    color: CHART_COLORS.orange,
    aliases: ["COENG", "COE", "ENG", "College of Engineering", "Engineering"],
  },
  {
    abbreviation: "COED",
    color: CHART_COLORS.teal,
    aliases: ["COED", "College of Education", "Education"],
  },
  {
    abbreviation: "CIT",
    color: CHART_COLORS.slate,
    aliases: [
      "CIT",
      "College of Industrial Technology",
      "Industrial Technology",
    ],
  },
];
export function departmentStyle(value) {
  const normalize = (name) =>
    String(name || "")
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "");
  const key = normalize(value);
  const style = DEPARTMENT_STYLES.find(({ aliases, abbreviation }) =>
    aliases.some((alias) => normalize(alias) === key ||
      (alias.startsWith("College of ") && normalize(alias + abbreviation) === key)),
  );
  return style
    ? {
        ...style,
        name: style.aliases.find((alias) => alias.startsWith("College of")),
      }
    : {
        abbreviation:
          value === "__missing__" ? "Not recorded" : String(value || "Other"),
        name:
          value === "__missing__" ? "Not recorded" : String(value || "Other"),
        color: CHART_COLORS.gray,
      };
}
