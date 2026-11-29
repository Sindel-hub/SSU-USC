import { SSU_PROGRAMS } from "../usc-admin/student-registration/js/ssu-programs.js";
import { hostedManagementCall } from "./hosted-management-client.js";
import { validateParticipationSchedule } from "./event-participation-model.mjs";
export function bindParticipationForm(form, source) {
  const panel = document.createElement("fieldset");
  panel.className = "event-form-section participation-card";
  panel.innerHTML =
    "<legend>Registration and attendance</legend><p>Asia/Manila time</p>";
  const enrollment = document.createElement("label");
  const requireEnrollment = document.createElement("input");
  requireEnrollment.type = "checkbox";
  enrollment.append(requireEnrollment, " Require current enrollment verification");
  panel.append(enrollment);
  const activityDate = form.querySelector("#eventDate");
  const schedules = new Map();
  for (const [title, prefix, attendance] of [
    ["Registration Schedule", "registration", false],
    ["Attendance Time-In Schedule", "timeIn", true],
    ["Attendance Time-Out Schedule", "timeOut", true],
  ]) {
    const group = document.createElement("fieldset");
    group.className = "participation-schedule-group";
    group.innerHTML = `<legend>${title}</legend><div class="participation-grid"></div>`;
    const columns = group.lastElementChild;
    for (const edge of ["Opens", "Closes"]) {
      const key = prefix + edge + "AtMs";
      const label =
        prefix === "registration"
          ? "Registration"
          : prefix === "timeIn"
            ? "Time-In"
            : "Time-Out";
      const field = document.createElement("div");
      const controlLabel = document.createElement("label");
      controlLabel.textContent = `${label} ${edge}`;
      const input = document.createElement("input");
      input.type = attendance ? "time" : "datetime-local";
      input.dataset.participationSchedule = key;
      const slot = { input, date: null, auto: true };
      if (attendance) {
        const dateLabel = document.createElement("label");
        dateLabel.textContent = `${label} ${edge} date`;
        slot.date = document.createElement("input");
        slot.date.type = "date";
        slot.date.dataset.attendanceDate = key;
        slot.date.addEventListener("input", () => {
          slot.auto = !slot.date.value;
        });
        dateLabel.append(slot.date);
        field.append(dateLabel);
      }
      controlLabel.append(input);
      field.append(controlLabel);
      columns.append(field);
      schedules.set(key, slot);
    }
    panel.append(group);
  }
  function applyAttendanceDate() {
    for (const slot of schedules.values()) {
      if (slot.date && slot.auto) slot.date.value = activityDate?.value || "";
    }
  }
  activityDate?.addEventListener("input", applyAttendanceDate);
  activityDate?.addEventListener("change", applyAttendanceDate);
  const grid = document.createElement("div");
  grid.className = "participation-grid";
  panel.append(grid);
  const groups = {};
  for (const [key, label] of Object.entries({
    college: "Departments",
    program: "Programs",
    yearLevel: "Year levels",
    section: "Sections",
  })) {
    const element = document.createElement("label");
    element.textContent = label;
    const select = document.createElement("select");
    select.multiple = true;
    select.size = 4;
    select.dataset.participationGroup = key;
    element.append(select);
    grid.append(element);
    groups[key] = select;
  }
  const all = document.createElement("label");
  all.className = "participation-all";
  all.innerHTML = '<input type="checkbox" checked> All students';
  panel.insertBefore(all, grid);
  const allControl = all.querySelector("input");
  allControl.onchange = () => {
    Object.values(groups).forEach((select) => {
      select.disabled = allControl.checked;
      select.parentElement.hidden = allControl.checked;
      if (allControl.checked)
        for (const option of select.options) option.selected = false;
    });
    more.hidden = allControl.checked;
    sync();
  };
  const more = document.createElement("button");
  more.type = "button";
  more.textContent = "Load student year levels and sections";
  panel.append(more);
  const message = document.createElement("p");
  message.role = "status";
  panel.append(message);
  const submit = form.querySelector('[type="submit"]');
  (submit.closest(".row-actions") || submit).before(panel);
  const values = (select) =>
    [...select.selectedOptions].map((option) => option.value);
  let academic = [],
    after = null;
  function fillOptions(select, options) {
    const selected = values(select);
    select.replaceChildren(
      ...[...new Set(options)].sort().map((value) => {
        const option = document.createElement("option");
        option.value = value;
        option.textContent = value;
        option.selected = selected.includes(value);
        return option;
      }),
    );
  }
  fillOptions(groups.college, Object.keys(SSU_PROGRAMS));
  function sync() {
    const colleges = values(groups.college);
    fillOptions(
      groups.program,
      Object.entries(SSU_PROGRAMS)
        .filter(([college]) => !colleges.length || colleges.includes(college))
        .flatMap(([, programs]) => programs),
    );
    const programs = values(groups.program);
    const available = academic.filter(
      (row) =>
        (!colleges.length || colleges.includes(row.college)) &&
        (!programs.length || programs.includes(row.program)),
    );
    fillOptions(
      groups.yearLevel,
      available.map((row) => row.yearLevel).filter(Boolean),
    );
    const years = values(groups.yearLevel);
    fillOptions(
      groups.section,
      available
        .filter((row) => !years.length || years.includes(row.yearLevel))
        .map((row) => row.section)
        .filter(Boolean),
    );
  }
  Object.values(groups).forEach((select) =>
    select.addEventListener("change", sync),
  );
  sync();
  more.addEventListener("click", async () => {
    more.disabled = true;
    try {
      const page = await hostedManagementCall("participationAcademicGroups", {
        source,
        after,
      });
      academic.push(...page.rows);
      after = page.next;
      sync();
      more.textContent = after
        ? "Load more student groups"
        : "Student groups loaded";
      more.disabled = !after;
      message.textContent = "";
    } catch (error) {
      message.textContent = error.message;
      more.disabled = false;
    }
  });
  const activityTimes = ["eventStartTime", "eventEndTime"].map((id) =>
    form.querySelector("#" + id),
  );
  let savedParticipation = null;
  function read() {
    const input = {
      targetParticipants: Object.fromEntries(
        Object.entries(groups).map(([key, select]) => [key, values(select)]),
      ),
    };
    const legacy =
      savedParticipation?.id && savedParticipation.participationVersion !== 1;
    if (legacy && [...schedules.values()].every(({ input }) => !input.value)) {
      return {
        registrationMode: savedParticipation.registrationMode || "none",
        externalRegistrationUrl:
          savedParticipation.externalRegistrationUrl || "",
      };
    }
    for (const [key, { input: control, date }] of schedules) {
      const value = date ? `${date.value}T${control.value}` : control.value;
      const saved = savedParticipation?.[key];
      input[key] =
        saved && value === localValue(saved)
          ? saved
          : Date.parse(value + ":00+08:00");
    }
    const result = validateParticipationSchedule(input);
    if (
      savedParticipation?.participationStarted &&
      Object.entries(result).some(
        ([key, value]) =>
          JSON.stringify(savedParticipation[key] ?? "") !==
          JSON.stringify(value ?? ""),
      )
    )
      throw Error(
        "Registration has started. Participation schedules and academic classifications are locked.",
      );
    return { ...result, requiresEnrollmentVerification: requireEnrollment.checked };
  }
  const localValue = (ms) =>
    ms ? new Date(ms + 8 * 3600000).toISOString().slice(0, 16) : "";
  let fillVersion = 0;
  function fill(saved = {}) {
    fillVersion++;
    savedParticipation = saved;
    const requireSchedule = !saved.id || saved.participationVersion === 1;
    enrollment.hidden = !requireSchedule;
    requireEnrollment.checked = saved.requiresEnrollmentVerification === true;
    requireEnrollment.disabled = saved.participationStarted === true;
    for (const control of activityTimes)
      if (control) control.required = requireSchedule;
    for (const [key, slot] of schedules) {
      slot.input.required = requireSchedule;
      if (slot.date) slot.date.required = requireSchedule;
      const value = localValue(saved[key]);
      if (slot.date) {
        slot.auto = !value;
        slot.date.value = value
          ? value.slice(0, 10)
          : activityDate?.value || "";
        slot.input.value = value.slice(11);
      } else {
        slot.input.value = value;
      }
    }
    for (const [key, select] of Object.entries(groups)) {
      const selected = saved.targetParticipants?.[key] || [];
      fillOptions(
        select,
        [...select.options].map((option) => option.value).concat(selected),
      );
      for (const option of select.options)
        option.selected = selected.includes(option.value);
    }
    allControl.checked = !Object.values(saved.targetParticipants || {}).some(
      (values) => values.length,
    );
    Object.values(groups).forEach((select) => {
      select.disabled = allControl.checked;
      select.parentElement.hidden = allControl.checked;
    });
    more.hidden = allControl.checked;
  }
  form.addEventListener("reset", () => {
    const version = fillVersion;
    queueMicrotask(() => {
      if (version === fillVersion) fill();
    });
  });
  fill();
  return { read, fill };
}
