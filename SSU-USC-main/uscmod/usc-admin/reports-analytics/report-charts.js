import { chartColor } from "../../shared/chart-colors.mjs";
import { count, percent } from "../../shared/consolidated-reporting-export.mjs";

export function element(tag, content, className) {
  const node = document.createElement(tag);
  if (content != null) node.textContent = content;
  if (className) node.className = className;
  return node;
}

export function button(text, onClick, className) {
  const node = element("button", text, className);
  node.type = "button";
  node.onclick = onClick;
  return node;
}

export function panel(title, subtitle) {
  const node = element("section", null, "reports-panel");
  const header = element("header", null, "reports-panel-head");
  header.append(element("h2", title));
  if (subtitle) header.append(element("p", subtitle));
  node.append(header);
  return node;
}

const monthLabel = new Intl.DateTimeFormat("en-PH", { month: "short", year: "2-digit", timeZone: "UTC" });
const publicMonth = month => monthLabel.format(new Date(month + "-01T00:00:00Z"));
const empty = (node, text) => node.append(element("p", text, "reports-chart-empty"));
const printable = (value, rate) => rate ? percent(value) : count(value);
function maxScale(values) {
  const peak = Math.max(1, ...values);
  const base = Math.max(1, 10 ** (Math.floor(Math.log10(peak)) - 1));
  return Math.ceil(peak / (4 * base)) * 4 * base;
}

export function metricGrid(parent, title, metrics) {
  const section = element("section", null, "reports-kpis");
  if (title) section.append(element("h2", title));
  const grid = element("dl", null, "reports-metrics");
  for (const { label, value, caption, icon } of metrics) {
    const card = element("div", null, "reports-metric");
    const term = element("dt", label);
    if (icon) {
      const mark = element("i", null, "fa-solid " + icon);
      mark.setAttribute("aria-hidden", "true");
      term.prepend(mark);
    }
    const figure = element("dd");
    figure.append(element("strong", value));
    if (caption) figure.append(element("small", caption));
    card.append(term, figure);
    grid.append(card);
  }
  section.append(grid);
  if (metrics.length) parent.append(section);
}

function keyList(node, series, className = "reports-legend") {
  const legend = element("ul", null, className);
  for (const [index, { label, color }] of series.entries()) {
    const marker = element("span", null, "reports-swatch");
    marker.style.setProperty("--series", color || chartColor(label, index));
    marker.dataset.series = index;
    const entry = element("li", null);
    entry.append(marker, element("span", label));
    legend.append(entry);
  }
  node.append(legend);
}

function axisLabels(max, rate) {
  const axis = element("div", null, "reports-axis");
  axis.setAttribute("aria-hidden", "true");
  for (let index = 0; index <= 4; index++) axis.append(element("span", max / 4 * index + (rate ? "%" : "")));
  return axis;
}

export function bars(node, rows, series, { onSelect, rate = false, integer = false, columns = false, emptyLabel = "No figures available for this selection." } = {}) {
  const values = rows.flatMap(row => series.map(({ key }) => row[key])).filter(Number.isFinite);
  if (!values.length) { empty(node, emptyLabel); return; }
  const max = rate ? 100 : integer ? Math.max(4, maxScale(values)) : maxScale(values);
  if (series.length > 1) keyList(node, series);
  const vertical = columns || rows.length * series.length <= 12 &&
    rows.every(row => row.label.length <= 16 && !row.note);
  const plot = element("div", null, vertical ? "reports-bars reports-bars-vertical" : "reports-bars");
  const axis = axisLabels(max, rate);
  const groups = vertical ? element("div", null, "reports-bar-columns") : plot;
  plot.append(axis);
  if (vertical) {
    groups.style.setProperty("--groups", rows.length);
    groups.style.setProperty("--series-count", series.length);
    plot.append(groups);
  }
  for (const row of rows) {
    const group = element("div", null, "reports-bar-group");
    const values = series.map(({ key, label }) => label + " " + printable(row[key], rate)).join(", ");
    const title = onSelect && row.selectable !== false
      ? button(row.label, () => onSelect(row), "reports-chart-link") : element("span", row.label);
    title.title = row.label + " · " + values;
    if (title.tagName === "BUTTON") {
      title.setAttribute("aria-label", row.label + " · " + values);
      group.classList.add("reports-bar-interactive");
      group.onclick = event => {
        if (!event.target.closest("button")) onSelect(row);
      };
    }
    group.append(title);
    if (row.note) group.append(element("small", row.note, "reports-bar-note"));

    for (const [index, { key, label, color }] of series.entries()) {
      const line = element("div", null, "reports-bar-row");
      const value = row[key];
      const track = element("div", null, "reports-bar-track");
      track.setAttribute("aria-hidden", "true");
      if (Number.isFinite(value)) {
        const bar = element("span", null, "reports-bar-fill");
        const size = Math.max(0, value) / max * 100 + "%";
        bar.style.setProperty("--size", size);
        if (vertical) line.style.setProperty("--size", size);
        bar.style.setProperty("--series", row.color || color || chartColor(label, index));
        bar.dataset.series = index;
        track.append(bar);
      }
      const result = element("strong", columns && !Number.isFinite(value) ? "—" : printable(value, rate));
      result.setAttribute("aria-label", label + " " + printable(value, rate));
      line.title = row.label + " · " + label + " " + printable(value, rate);
      line.append(track, result);
      group.append(line);
    }
    groups.append(group);
  }
  node.append(plot);
}

export function donut(node, entries, { center = "Records", onSelect, emptyLabel = "No records for this selection." } = {}) {
  if (!entries.length) { empty(node, emptyLabel); return; }
  const total = entries.reduce((sum, entry) => sum + entry.value, 0);
  const wrap = element("div", null, "reports-donut-wrap");
  const ring = element("div", null, "reports-donut");
  ring.setAttribute("aria-live", "polite");
  const number = element("strong", count(total));
  const caption = element("span", center);
  ring.append(number, caption);
  const legend = element("ul", null, "reports-donut-legend");
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 100 100");
  svg.setAttribute("aria-hidden", "true");
  svg.classList.add("reports-donut-slices");
  let edge = 0;
  const segments = [], controls = [];
  let selected;
  const pick = entry => {
    selected = selected === entry ? null : entry;
    number.textContent = count(selected?.value ?? total);
    caption.textContent = selected?.label ?? center;
    for (const segment of segments) {
      segment.slice.classList.toggle("is-selected", segment.entry === selected);
      segment.slice.classList.toggle("is-faded", Boolean(selected && segment.entry !== selected));
    }
    for (const control of controls) control.button.setAttribute("aria-pressed", String(control.entry === selected));
  };
  for (const [index, entry] of entries.entries()) {
    const color = entry.color || chartColor(entry.label, index);
    const share = total ? entry.value / total * 100 : 0;
    if (share > 0) {
      const slice = document.createElementNS(svg.namespaceURI, "circle");
      for (const [key, value] of Object.entries({
        cx: 50, cy: 50, r: 41.5, pathLength: 100, fill: "none",
        stroke: color, "stroke-width": 17, "stroke-dasharray": `${share} ${100 - share}`,
        "stroke-dashoffset": -edge, transform: "rotate(-90 50 50)",
      })) slice.setAttribute(key, value);
      const angle = (edge + share / 2) / 100 * 2 * Math.PI;
      slice.style.setProperty("--slice-offset", `${4 * Math.sin(angle)}px ${-4 * Math.cos(angle)}px`);
      slice.addEventListener("click", () => pick(entry));
      svg.append(slice);
      segments.push({ entry, slice });
      edge += share;
    }
    const li = element("li");
    const detail = entry.selectable !== false ? button(null, () => {
      pick(entry);
      onSelect?.(entry);
    }, "reports-chart-link") : element("div");
    if (detail.tagName === "BUTTON") {
      detail.setAttribute("aria-pressed", "false");
      controls.push({ entry, button: detail });
    }
    const swatch = element("span", null, "reports-swatch");
    swatch.style.setProperty("--series", color);
    detail.append(swatch, element("span", entry.label), element("strong", count(entry.value)),
      element("span", total ? percent(share) : "—", "reports-donut-percent"));
    detail.title = entry.label + " · " + count(entry.value) + (total ? " · " + percent(share) : "");
    li.append(detail);
    legend.append(li);
  }
  if (total) {
    ring.classList.add("reports-interactive-donut");
    ring.prepend(svg);
  }
  wrap.append(ring, legend);
  node.append(wrap);
  if (!total) empty(node, emptyLabel);
}

export function trend(node, rows, series, { rate = false, integer = false } = {}) {
  const values = rows.flatMap(row => series.map(({ key }) => row[key])).filter(Number.isFinite);
  if (!rows.length || !values.length) {
    empty(node, "Select a period with at least two months of available figures to see a trend.");
    return;
  }
  const max = rate ? 100 : integer ? Math.max(4, maxScale(values)) : maxScale(values);
  const canvas = element("canvas");
  canvas.width = 880;
  canvas.height = 220;
  canvas.setAttribute("aria-hidden", "true");
  const context = canvas.getContext("2d");
  const left = 12, top = 8, height = 204;
  const x = index => left + (canvas.width - 2 * left) * (.5 + index) / rows.length;
  const y = value => top + height * (1 - value / max);
  context.strokeStyle = "#dce7f3";
  for (let tick = 0; tick <= 4; tick++) {
    context.beginPath();
    context.moveTo(0, y(max / 4 * tick));
    context.lineTo(canvas.width, y(max / 4 * tick));
    context.stroke();
  }
  series.forEach(({ key, label, color }, index) => {
    context.strokeStyle = context.fillStyle = color || chartColor(label, index);
    context.setLineDash(index === 1 ? [8, 6] : index === 2 ? [2, 7] : []);
    context.lineWidth = 3;
    context.beginPath();
    rows.forEach((row, point) => {
      if (!Number.isFinite(row[key])) return;
      if (Number.isFinite(rows[point - 1]?.[key])) context.lineTo(x(point), y(row[key]));
      else context.moveTo(x(point), y(row[key]));
    });
    context.stroke();
    rows.forEach((row, point) => {
      if (!Number.isFinite(row[key])) return;
      context.beginPath();
      context.arc(x(point), y(row[key]), 4, 0, 2 * Math.PI);
      context.fill();
    });
  });
  keyList(node, series);
  const frame = element("div", null, "reports-trend");
  const scale = axisLabels(max, rate);
  frame.append(scale, canvas);
  const months = element("div", null, "reports-trend-months");
  const info = element("p", null, "reports-trend-values");
  info.setAttribute("aria-live", "polite");
  const update = row => {
    for (const [index, control] of [...months.children].entries()) control.setAttribute("aria-pressed", String(rows[index] === row));
    info.replaceChildren(element("strong", publicMonth(row.month)), ...series.map(({ key, label }) =>
      element("span", label + " " + printable(row[key], rate))));
  };
  for (const row of rows) {
    const control = button(publicMonth(row.month), () => update(row), "reports-chart-link");
    control.title = series.map(({ key, label }) => label + " " + printable(row[key], rate)).join(" · ");
    control.onpointerenter = () => update(row);
    control.onfocus = () => update(row);
    months.append(control);
  }
  frame.append(months);
  update(rows.at(-1));
  node.append(frame, info);
}
