export function connectTracklistQr({ payload, label, filename, host, trigger, dialog, download }) {
  const code = globalThis.qrcode(0, "M");
  code.addData(payload);
  code.make();
  const svg = code.createSvgTag({ cellSize: 6, margin: 24, scalable: true, alt: label });
  host.innerHTML = svg;
  trigger.disabled = false;
  download.disabled = false;

  trigger.addEventListener("click", () => {
    dialog.querySelector(".participation-qr").innerHTML = svg;
    dialog.showModal();
    dialog.scrollTop = 0;
  });
  dialog.querySelector(".participation-close").addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", () => trigger.focus({ preventScroll: true }));
  download.addEventListener("click", () => {
    const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
}
