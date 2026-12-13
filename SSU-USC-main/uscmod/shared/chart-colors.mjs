export const CHART_COLORS = Object.freeze({
  blue: "#A4CEE7",
  teal: "#67B9C3",
  violet: "#B8A5E9",
  amber: "#F0C46D",
  red: "#E799AC",
  slate: "#A5B6CD",
  green: "#ADDA97",
  orange: "#EDAE81",
  gray: "#C2CAD4",
});

const { blue, teal, violet, amber, red, slate, green, orange, gray } = CHART_COLORS;

export const CHART_SERIES = Object.freeze([blue, teal, violet, amber, slate, "#4C91C0", "#D0A5D3"]);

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
