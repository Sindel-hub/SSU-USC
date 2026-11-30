import { SSU_PROGRAMS } from "../usc-admin/student-registration/js/ssu-programs.js";
import { validateParticipationSchedule } from "./event-participation-model.mjs?v=audience-1";
export function bindParticipationForm(form) {
  const panel = document.createElement("div");
  panel.className = "event-form-section participation-card activity-schedule";
  const enrollment = document.createElement("label");
  const requireEnrollment = document.createElement("input");
  requireEnrollment.type = "checkbox";
  enrollment.append(requireEnrollment, " Require current enrollment verification");
  enrollment.className = "activity-enrollment-option";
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
      controlLabel.append(input);
      field.append(controlLabel);
      columns.append(field);
      schedules.set(key, { input, attendance });
    }
    panel.append(group);
  }
  panel.append(enrollment);
  const audience = form.querySelector("#eventAudience");
  const audienceGroups = document.createElement("fieldset");
  audienceGroups.className = "activity-audience-groups";
  audienceGroups.innerHTML = "<legend>Target departments</legend><p>Leave a department’s programs unchecked to include every program in that department.</p>";
  const departmentGrid = document.createElement("div");
  departmentGrid.className = "activity-audience-grid";
  audienceGroups.append(departmentGrid);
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
    departmentGrid.append(department);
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
    for (const [key, { input: control, attendance }] of schedules) {
      const value = attendance ? `${activityDate.value}T${control.value}` : control.value;
      const saved = savedParticipation?.[key];
      const savedLocal = localValue(saved);
      // Keep historical attendance dates when the activity date and time are untouched.
      const unchanged = attendance
        ? activityDate.value === savedParticipation?.eventDate && control.value === savedLocal.slice(11)
        : value === savedLocal;
      input[key] = saved && unchanged ? saved : Date.parse(value + ":00+08:00");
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
    for (const [key, { input, attendance }] of schedules) {
      input.required = requireSchedule;
      const value = localValue(saved[key]);
      input.value = attendance ? value.slice(11) : value;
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
