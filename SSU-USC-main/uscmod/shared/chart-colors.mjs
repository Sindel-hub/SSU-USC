export const CHART_COLORS = Object.freeze({
  blue: "#2566CB",
  teal: "#0C879C",
  violet: "#7654C8",
  amber: "#B47716",
  red: "#C44F68",
  slate: "#627D9D",
  green: "#168566",
  orange: "#C66326",
  gray: "#66717F",
});

const { blue, teal, violet, amber, red, slate, green, orange, gray } = CHART_COLORS;

export const CHART_SERIES = Object.freeze([blue, teal, violet, amber, slate, "#326C9D", "#9C629D"]);

export const COMPLAINT_STATUS_COLORS = Object.freeze({
  Submitted: blue,
  "Under Review": violet,
  "In Progress": orange,
  Resolved: green,
  Closed: gray,
  Other: slate,
});

const semanticColors = new Map(Object.entries({
  registered: blue,
  attended: teal,
  "checked in": teal,
  "checked-in": teal,
  "time-in": teal,
  completed: violet,
  incomplete: amber,
  pending: amber,
  "awaiting attendance": amber,
  "awaiting completion": amber,
  absent: red,
  "did not attend": red,
  cancelled: red,
  provisional: slate,
  unscheduled: slate,
  upcoming: blue,
  active: teal,
  ...Object.fromEntries(Object.entries(COMPLAINT_STATUS_COLORS).map(([key, value]) => [key.toLowerCase(), value])),
}));

export function chartColor(label, index = 0) {
  return semanticColors.get(String(label ?? "").trim().toLowerCase()) ?? CHART_SERIES[Math.max(0, index) % CHART_SERIES.length];
}
