// Signals contain only the activity key. Listeners re-read through the authorized API.
const signal = "usc-attendance-changed";
export function announceAttendanceChange(source, eventId) {
  const detail = { source, eventId };
  window.dispatchEvent(new CustomEvent(signal, { detail }));
  if (typeof BroadcastChannel === "function") {
    const channel = new BroadcastChannel(signal);
    channel.postMessage(detail);
    channel.close();
  }
}

export function listenAttendanceChanges(callback) {
  const local = (event) => callback(event.detail);
  const remote = (event) => callback(event.data);
  window.addEventListener(signal, local);
  const channel =
    typeof BroadcastChannel === "function"
      ? new BroadcastChannel(signal)
      : null;
  channel?.addEventListener("message", remote);
  return () => {
    window.removeEventListener(signal, local);
    channel?.close();
  };
}
