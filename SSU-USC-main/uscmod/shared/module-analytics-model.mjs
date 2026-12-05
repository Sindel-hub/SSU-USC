import { ratio } from "./reporting-model.mjs";
export const YEAR_LABELS = [
  "First Year",
  "Second Year",
  "Third Year",
  "Fourth Year",
  "Fifth Year",
];
export function yearKey(value = "") {
  const s = String(value).toLowerCase(),
    n = s.match(/[1-5]/)?.[0];
  return (
    n ||
    String(
      YEAR_LABELS.findIndex((label) =>
        s.includes(label.split(" ")[0].toLowerCase()),
      ) + 1,
    ).replace(/^0$/, "") ||
    String(value || "__missing__")
  );
}
export function scopeRows(rows, state = {}) {
  return rows.filter(
    (r) =>
      (!state.college ||
        (state.college === "__missing__"
          ? !r.college
          : r.college === state.college)) &&
      (!state.program ||
        (state.program === "__missing__"
          ? !r.program
          : r.program === state.program)) &&
      (!state.year || yearKey(r.yearLevel) === state.year) &&
      (!state.section ||
        (state.section === "__missing__"
          ? !r.section
          : r.section === state.section)),
  );
}
const participationOrder = [
  "college",
  "program",
  "yearLevel",
  "section",
  "fullName",
  "studentId",
];
const unrecordedYearOrder = YEAR_LABELS.length + 1;
export function compareParticipationRecords(a, b, sort) {
  const fields = participationOrder.includes(sort)
    ? [sort, ...participationOrder.filter((field) => field !== sort)]
    : participationOrder;
  for (const field of fields) {
    const order =
      field === "yearLevel"
        ? (Number(yearKey(a.yearLevel)) || unrecordedYearOrder) -
          (Number(yearKey(b.yearLevel)) || unrecordedYearOrder)
        : String(a[field] || "").localeCompare(String(b[field] || ""), undefined, {
            numeric: true,
          });
    if (order) return order;
  }
  return 0;
}
export function attendanceSummary(rows, event, now) {
  const registered = rows.filter((r) => r.registered),
    attended = registered.filter((r) => r.timeInAtMs != null).length,
    closed =
      Number(event.timeOutClosesAtMs) > 0 && now >= event.timeOutClosesAtMs,
    absent = registered.filter((r) => r.status === "Absent").length,
    finalized =
      closed &&
      registered.every((r) =>
        r.identityVerified !== false && ["Completed", "Incomplete", "Absent"].includes(r.status),
      );
  return {
    registered: registered.length,
    attended,
    absent: closed && (finalized || absent > 0) ? absent : null,
    incomplete: registered.filter((r) => r.status === "Incomplete").length,
    checkedIn: registered.filter((r) => r.status === "Checked In").length,
    awaiting: registered.filter((r) => r.status === "Registered").length,
    pending: registered.filter(
      (r) => !["Completed", "Incomplete", "Absent"].includes(r.status),
    ).length,
    attendanceRate: ratio(attended, registered.length),
    completedAttendanceRate: ratio(registered.filter(r =>
      r.status === "Completed" && r.timeInAtMs != null && r.timeOutAtMs != null).length, registered.length),
    absenceRate: finalized ? ratio(absent, registered.length) : null,
    finalized,
  };
}
export function breakdown(rows, key, event, now) {
  const map = new Map();
  for (const r of rows) {
    const value = r[key] || "__missing__";
    if (!map.has(value)) map.set(value, []);
    map.get(value).push(r);
  }
  return [...map]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([value, records]) => ({
      value,
      label: value === "__missing__" ? "Not recorded" : value,
      rows: records,
      ...attendanceSummary(records, event, now),
      sections: new Set(records.map((r) => r.section).filter(Boolean)).size,
    }));
}
export function yearBreakdown(rows, event, now) {
  const result = YEAR_LABELS.map((label, i) => {
    const records = rows.filter((r) => yearKey(r.yearLevel) === String(i + 1));
    return {
      value: String(i + 1),
      label,
      available: records.length > 0,
      rows: records,
      ...attendanceSummary(records, event, now),
    };
  });
  const extra = [
    ...new Set(
      rows
        .map((r) => yearKey(r.yearLevel))
        .filter((v) => !["1", "2", "3", "4", "5"].includes(v)),
    ),
  ];
  return result.concat(
    extra.map((value) => {
      const records = rows.filter((r) => yearKey(r.yearLevel) === value);
      return {
        value,
        label: value === "__missing__" ? "Not recorded" : value,
        available: true,
        rows: records,
        ...attendanceSummary(records, event, now),
      };
    }),
  );
}
export function selectScope(state, type, value, rows) {
  if (type === "college")
    return { college: value, program: "", year: "", section: "" };
  if (!state.college && type === "program") return state;
  if (type === "program")
    return {
      ...state,
      program: value,
      year:
        rows &&
        state.year &&
        !scopeRows(rows, {
          college: state.college,
          program: value,
          year: state.year,
        }).length
          ? ""
          : state.year || "",
      section: "",
    };
  if (type === "year") return { ...state, year: value, section: "" };
  return { ...state, section: value };
}

// Match the stored college names, abbreviations and equivalent slug identifiers.
const DEPARTMENT_STYLES = [
  {
    abbreviation: "CAS",
    color: "#142D5C",
    aliases: ["CAS", "College of Arts and Sciences", "Arts and Sciences"],
  },
  {
    abbreviation: "CONHS",
    color: "#EC4899",
    aliases: [
      "CONHS",
      "CON",
      "College of Nursing and Health Sciences",
      "Nursing and Health Sciences",
    ],
  },
  {
    abbreviation: "COENG",
    color: "#DC2626",
    aliases: ["COENG", "COE", "ENG", "College of Engineering", "Engineering"],
  },
  {
    abbreviation: "COED",
    color: "#3B82F6",
    aliases: ["COED", "College of Education", "Education"],
  },
  {
    abbreviation: "CIT",
    color: "#16A34A",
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
  const style = DEPARTMENT_STYLES.find((department) =>
    department.aliases.some((alias) => normalize(alias) === normalize(value)),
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
        color: "#7A8797",
      };
}
