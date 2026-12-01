export function connectTracklistQr({ payload, label, filename, host, trigger, dialog, download }) {
  const code = globalThis.qrcode(0, "M");
  code.addData(payload);
  code.make();
  const svg = code.createSvgTag({ cellSize: 6, margin: 24, scalable: true, alt: label });
  const cells = code.getModuleCount();
  const side = (cells + 8) * 12;
  const canvas = Object.assign(document.createElement("canvas"), { width: side, height: side });
  const context = canvas.getContext("2d");
  context.fillStyle = "#fff";
  context.fillRect(0, 0, side, side);
  context.fillStyle = "#000";
  for (let row = 0; row < cells; row++) {
    for (let column = 0; column < cells; column++) {
      if (code.isDark(row, column)) context.fillRect((column + 4) * 12, (row + 4) * 12, 12, 12);
    }
  }
  const png = canvas.toDataURL("image/png");
  const pngName = filename.replace(/\.svg$/i, ".png");
  let imageFile;
  canvas.toBlob(blob => {
    if (blob) imageFile = new File([blob], pngName, { type: "image/png" });
  });
  const details = document.createElement("details");
  details.className = "qr-save-fallback";
  const summary = document.createElement("summary");
  summary.textContent = "Save image manually";
  const instructions = document.createElement("p");
  instructions.textContent = "Touch and hold the QR image, then choose Save Image.";
  const image = new Image();
  image.src = png;
  image.alt = label;
  details.append(summary, instructions, image);
  download.after(details);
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
  download.addEventListener("click", async () => {
    const mobile = matchMedia("(pointer: coarse)").matches;
    const files = imageFile ? [imageFile] : [];
    if (mobile && files.length && navigator.share && navigator.canShare?.({ files })) {
      try { await navigator.share({ files }); }
      catch (error) {
        if (error.name !== "AbortError") details.open = true;
      }
      return;
    }
    const link = document.createElement("a");
    link.href = png;
    link.download = pngName;
    dialog.append(link);
    link.click();
    link.remove();
    if (mobile) details.open = true;
  });
}
