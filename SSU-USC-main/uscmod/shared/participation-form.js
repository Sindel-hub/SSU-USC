import { SSU_PROGRAMS } from "../usc-admin/student-registration/js/ssu-programs.js";
import { validateParticipationSchedule } from "./event-participation-model.mjs?v=audience-1";
export function bindParticipationForm(form) {
  const panel = document.createElement("fieldset");
  panel.className = "event-form-section participation-card activity-schedule";
  panel.innerHTML =
    "<legend>Registration and attendance</legend><p>Asia/Manila time</p>";
  const enrollment = document.createElement("label");
  const requireEnrollment = document.createElement("input");
  requireEnrollment.type = "checkbox";
  enrollment.append(requireEnrollment, " Require current enrollment verification");
  enrollment.className = "activity-enrollment-option";
  const meta = document.createElement("div");
  meta.className = "activity-schedule-meta";
  meta.append(panel.querySelector("p"), enrollment);
  panel.append(meta);
  const activityDate = form.querySelector("#eventDate");
  const schedules = new Map();
  for (const [title, prefix, attendance] of [
    ["Registration", "registration", false],
    ["Attendance time-in", "timeIn", true],
    ["Attendance time-out", "timeOut", true],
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
  const audience = form.querySelector("#eventAudience");
  const audienceGroups = document.createElement("fieldset");
  audienceGroups.className = "activity-audience-groups";
  audienceGroups.innerHTML = "<legend>Target departments</legend><p>Leave a department’s programs unchecked to include every program in that department.</p>";
  audience.closest(".grid-2").after(audienceGroups);
  const legacyNotice = document.createElement("p");
  legacyNotice.className = "activity-audience-legacy";
  legacyNotice.hidden = true;
  audienceGroups.after(legacyNotice);
  const departments = new Map();

  function checkbox(labelText, value) {
    const label = document.createElement("label");
    const input = document.createElement("input");
    input.type = "checkbox";
    input.value = value;
    label.append(input, labelText);
    return { label, input };
  }

  for (const [college, degrees] of Object.entries(SSU_PROGRAMS)) {
    const department = document.createElement("div");
    department.className = "activity-audience-department";
    const { label, input } = checkbox(college, college);
    input.dataset.audienceDepartment = "";
    const programs = document.createElement("fieldset");
    programs.className = "activity-audience-programs";
    const legend = document.createElement("legend");
    legend.textContent = `Programs in ${college}`;
    programs.append(legend);
    const choices = new Map(degrees.map(degree => {
      const choice = checkbox(degree, degree);
      programs.append(choice.label);
      return [degree, choice.input];
    }));
    department.append(label, programs);
    audienceGroups.append(department);
    departments.set(college, { input, programs, choices });
  }
  let audienceEdited = false;
  function syncAudience() {
    audienceGroups.hidden = audience.value !== "Selected Group";
    for (const { input, programs, choices } of departments.values()) {
      programs.hidden = !input.checked;
      if (!input.checked) for (const choice of choices.values()) choice.checked = false;
    }
  }
  function changeAudience() {
    audienceEdited = true;
    legacyNotice.hidden = true;
    syncAudience();
  }
  audience.addEventListener("change", changeAudience);
  audienceGroups.addEventListener("change", changeAudience);
  const submit = form.querySelector('[type="submit"]');
  (submit.closest(".row-actions") || submit).before(panel);
  const activityTimes = ["eventStartTime", "eventEndTime"].map((id) =>
    form.querySelector("#" + id),
  );
  let savedParticipation = null;
  function read() {
    const legacy =
      savedParticipation?.id && savedParticipation.participationVersion !== 1;
    if (legacy && [...schedules.values()].every(({ input }) => !input.value)) {
      if (audienceEdited) throw Error("Complete the schedules before changing the audience of this older activity.");
      return {
        audience: audience.value,
        registrationMode: savedParticipation.registrationMode || "none",
        externalRegistrationUrl: savedParticipation.externalRegistrationUrl || "",
      };
    }
    const savedTarget = savedParticipation?.targetParticipants;
    const hasLegacyTarget = savedTarget && !savedTarget.programsByCollege;
    const selected = audience.value === "Selected Group"
      ? [...departments].filter(([, group]) => group.input.checked)
      : [];
    const input = {
      audience: audience.value,
      targetParticipants: hasLegacyTarget && !audienceEdited ? savedTarget : {
        college: selected.map(([college]) => college),
        programsByCollege: Object.fromEntries(selected.map(([college, { choices }]) => [
          college, [...choices].filter(([, option]) => option.checked).map(([program]) => program),
        ])),
      },
    };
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
        ([key, value]) => key !== "targetParticipants" &&
          JSON.stringify(savedParticipation[key] ?? "") !== JSON.stringify(value ?? ""),
      )
    )
      throw Error(
        "Registration has started. Participation schedules and academic classifications are locked.",
      );
    return { ...result, audience: audience.value, requiresEnrollmentVerification: requireEnrollment.checked };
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
    const target = saved.targetParticipants || {};
    const hasTarget = ["college", "program", "yearLevel", "section"].some(key => target[key]?.length);
    audience.value = hasTarget ? "Selected Group" : "All Departments";
    audienceEdited = false;
    audience.disabled = saved.participationStarted === true;
    audienceGroups.disabled = audience.disabled;
    legacyNotice.hidden = !hasTarget || Boolean(target.programsByCollege);
    legacyNotice.textContent = "This activity has saved audience restrictions. They stay in effect unless you change the audience.";
    for (const [college, { input, choices }] of departments) {
      input.checked = target.college?.includes(college) ||
        (!target.college?.length && [...choices.keys()].some(program => target.program?.includes(program)));
      for (const [program, choice] of choices) {
        choice.checked = (target.programsByCollege?.[college] || target.program || []).includes(program);
      }
    }
    syncAudience();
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
