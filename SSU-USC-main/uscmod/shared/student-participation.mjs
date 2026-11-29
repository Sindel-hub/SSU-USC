function registrationTime(row) {
  const value = row.registeredAtMs ?? row.registeredAt;
  return typeof value === "number"
    ? value
    : (value?.toMillis?.() ??
        (value?._seconds ? value._seconds * 1000 : Date.parse(value) || 0));
}
// Student presentation preserves the attendance service's completion requirements.
export function studentStatus(row) {
  if (row.status === "Completed") return "Attended";
  if (row.status === "Checked In") return "Checked In";
  if (row.status === "Incomplete") return "Incomplete Attendance";
  return row.status === "Absent" ? "Absent" : "Registered";
}
export function participationRows(
  rows,
  {
    type = "",
    sort = "newest",
    term = "",
    status = "",
    from = "",
    until = "",
  } = {},
) {
  const order = ["Registered", "Checked In", "Incomplete Attendance", "Attended", "Absent"];
  return rows
    .filter(
      (r) =>
        r.status !== "Not Registered" &&
        (!type || r.source === type) &&
        (!term ||
          String(r.eventSnapshot?.title || "")
            .toLowerCase()
            .includes(term.toLowerCase())) &&
        (!status || studentStatus(r) === status) &&
        (!from || r.eventSnapshot?.eventDate >= from) &&
        (!until || r.eventSnapshot?.eventDate <= until),
    )
    .sort((a, b) => {
      const date = registrationTime(b) - registrationTime(a);
      return sort === "status"
        ? order.indexOf(studentStatus(a)) - order.indexOf(studentStatus(b)) ||
            date
        : sort === "oldest"
          ? -date
          : date;
    });
}
export async function loadStudentParticipation(call, studentUid) {
  const rows = new Map(),
    seen = new Set();
  let after = null;
  do {
    const page = await call("participationHistory", { studentUid, after });
    for (const r of page.rows || [])
      if (["events", "programs"].includes(r.source))
        rows.set(`${r.source}/${r.eventId}`, r);
    after = page.next;
    if (after && seen.has(after))
      throw Error("Unable to finish loading participation history.");
    if (after) seen.add(after);
  } while (after);
  return [...rows.values()];
}
export function participationTotals(rows, source) {
  const registered = rows.filter(
    (r) => r.source === source && r.status !== "Not Registered",
  );
  return {
    registered: registered.length,
    attended: registered.filter((r) => studentStatus(r) === "Attended").length,
  };
}
