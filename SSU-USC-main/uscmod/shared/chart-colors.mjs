export const CHART_COLORS = Object.freeze({
  blue: "#2382B8",
  lightBlue: "#A5D5E8",
  cyan: "#38BDF8",
  teal: "#74C9C5",
  amber: "#F4CA64",
  red: "#EF8585",
  slate: "#A5B6CD",
  green: "#8BC464",
  orange: "#EDAE81",
  gray: "#94A3B8",
});

const { blue, lightBlue, cyan, teal, amber, red, slate, green, orange, gray } = CHART_COLORS;

export const CHART_SERIES = Object.freeze([blue, teal, green, amber, slate, cyan, orange, red]);

export const COMPLAINT_STATUS_COLORS = Object.freeze({
  Submitted: blue,
  "Under Review": cyan,
  "In Progress": amber,
  Resolved: green,
  Closed: gray,
  Other: slate,
});

const semanticColors = new Map(Object.entries({
  registered: lightBlue,
  attended: blue,
  "checked in": blue,
  "checked-in": blue,
  "time-in": blue,
  completed: green,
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
