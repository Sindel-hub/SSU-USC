import { hostedManagementCall } from "./hosted-management-client.js";

export const read = (view, options = {}) => hostedManagementCall("governanceRead", { view, ...options });
export const act = (command, options = {}) => hostedManagementCall("governanceAction", { command, ...options });
const formatDate = new Intl.DateTimeFormat("en-PH", { dateStyle: "medium", timeZone: "Asia/Manila" });
const formatTime = new Intl.DateTimeFormat("en-PH", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Manila" });
export const dateLabel = date => date ? formatDate.format(new Date(date + "T00:00:00+08:00")) : "";
export const timeLabel = stamp => stamp ? formatTime.format(stamp) : "";
export const percent = rate => rate == null ? "—" : rate.toLocaleString("en-PH", { maximumFractionDigits: 1 }) + "%";
export const labelStatus = status => ({
  review: "Pending approval", consolidation: "For consolidation", approved: "Ready to publish",
  open: "Scanning open", closed: "Absence review", returned: "Returned",
})[status] || (status ? status[0].toUpperCase() + status.slice(1) : "Awaiting scan");

export function el(tag, className = "", ...children) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  element.append(...children.filter(child => child !== null && child !== undefined).map(child =>
    child instanceof Node ? child : String(child)));
  return element;
}
export function status() {
  const element = el("p", "gov-status");
  element.setAttribute("role", "status");
  return element;
}
export async function run(control, message, operation) {
  control.disabled = true;
  message.textContent = "";
  try {
    await operation();
  } catch (error) {
    message.textContent = error.message;
  } finally {
    control.disabled = false;
  }
}
export function button(label, listener, className = "") {
  const element = el("button", "gov-button " + className, label);
  element.type = "button";
  element.addEventListener("click", listener);
  return element;
}
export function dialog(title) {
  const panel = el("dialog", "gov-dialog gov-design");
  const heading = el("h2", "", title);
  heading.id = "governance-" + crypto.randomUUID();
  panel.setAttribute("aria-labelledby", heading.id);
  const close = button("Close", () => panel.close());
  const body = el("div", "gov-dialog-body");
  panel.append(el("header", "gov-dialog-header", heading, close), body);
  panel.addEventListener("close", () => panel.remove(), { once: true });
  document.body.append(panel);
  panel.showModal();
  return { panel, body };
}
export function field(title, name, { type = "text", value = "", required = false, options, placeholder, max = 160 } = {}) {
  const input = el(options ? "select" : type === "textarea" ? "textarea" : "input");
  if (options) input.append(...options.map(([id, text]) => new Option(text, id)));
  else if (type === "textarea") input.rows = 4;
  else input.type = type;
  if (!options && ["text", "search", "textarea"].includes(type)) input.maxLength = max;
  input.name = name;
  input.required = required;
  if (placeholder) input.placeholder = placeholder;
  if (type !== "file") input.value = value || "";
  return el("label", "gov-field", el("span", "", title), input);
}
export const options = values => values.map(value => [value, value]);
export const choices = (label, values) => [["", label], ...values];
export function formDialog(title, fields, label, save, onSuccess) {
  const { panel, body } = dialog(title);
  const form = el("form", "gov-form", ...fields);
  const saveButton = el("button", "gov-button gov-primary", label);
  const message = status();
  form.append(message, el("div", "gov-actions", saveButton));
  body.append(form);
  form.addEventListener("submit", event => {
    event.preventDefault();
    void run(saveButton, message, async () => {
      await save(new FormData(form));
      await onSuccess?.();
      panel.close();
    });
  });
  return form;
}
export function metric(value, label) {
  return el("div", "gov-metric", el("strong", "", value), el("span", "", label));
}
export function empty(text) { return el("p", "gov-muted", text); }
export function dateAndTerm(row) {
  return [dateLabel(row.date), row.term].filter(Boolean).join(" · ");
}
export function listItem(title, description, actions, state) {
  return el("article", "gov-row",
    el("div", "", el("h4", "", title), description ? empty(description) : null),
    el("div", "gov-actions", state ? el("span", "gov-badge", labelStatus(state)) : null, ...actions));
}
export function table(headers, entries) {
  const header = el("tr", "", ...headers.map(title => {
    const cell = el("th", "", title);
    cell.scope = "col";
    return cell;
  }));
  return el("div", "gov-table-wrap", el("table", "gov-table",
    el("thead", "", header),
    el("tbody", "", ...entries.map(row => el("tr", "", ...row.map(value => el("td", "", value)))))));
}
export function mutate(command, data, refresh, message, label) {
  return button(label, event => run(event.currentTarget, message, async () => {
    await act(command, data);
    await refresh();
  }));
}
export function requestReason(title, command, data, refresh, extraFields = []) {
  formDialog(title, [...extraFields, field("Reason", "reason", { type: "textarea", max: 1500, required: true })],
    "Save", form => act(command, { ...data, ...Object.fromEntries(form) }), refresh);
}
export async function encodePdf(file) {
  if (!file?.size) return null;
  if (file.size > 512 * 1024) throw Error("Choose a PDF no larger than 512 KB.");
  const data = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error("The PDF could not be read."));
    reader.readAsDataURL(file);
  });
  return { base64: data.split(",", 2)[1], filename: file.name };
}
export function attachment(record) {
  const message = status();
  const actions = el("div", "gov-actions");
  const load = button("Load PDF", event => run(event.currentTarget, message, async () => {
    const result = await read("attachment", { id: record.id });
    const bytes = Uint8Array.from(atob(result.base64), value => value.charCodeAt(0));
    const url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
    const panel = actions.closest("dialog");
    if (!panel?.open) {
      URL.revokeObjectURL(url);
      return;
    }
    panel.addEventListener("close", () => setTimeout(() => URL.revokeObjectURL(url), 30000), { once: true });
    const open = el("a", "gov-button", "View PDF");
    Object.assign(open, { href: url, target: "_blank", rel: "noopener noreferrer" });
    const download = el("a", "gov-button", "Download PDF");
    Object.assign(download, { href: url, download: result.filename });
    actions.replaceChildren(open, download);
  }));
  actions.append(load);
  return el("section", "gov-document", actions, message);
}
