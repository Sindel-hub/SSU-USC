import { db } from "../firebase/firebase-config.js";
import {
  collection,
  doc,
  getDoc,
  getDocs,
  orderBy,
  query
} from "https://www.gstatic.com/firebasejs/12.12.0/firebase-firestore.js";

function clean(value = "") { return String(value || "").trim(); }

function base64ToBytes(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function joinBytes(parts) {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const output = new Uint8Array(total);
  let offset = 0;
  parts.forEach((part) => {
    output.set(part, offset);
    offset += part.length;
  });
  return output;
}

export function complaintAttachmentMeta(complaint = {}) {
  return {
    complaintId: clean(complaint.id || complaint.complaintId),
    name: clean(complaint.attachmentName || complaint.fileName),
    type: clean(complaint.attachmentType || complaint.fileType) || "application/octet-stream",
    size: Number(complaint.attachmentSize || 0) || 0,
    bucket: clean(complaint.attachmentStorageBucket || complaint.bucket),
    path: clean(complaint.attachmentStoragePath || complaint.attachmentPath || complaint.storagePath || complaint.filePath),
    directUrl: clean(complaint.attachmentUrl || complaint.fileUrl || complaint.publicUrl || complaint.url)
  };
}

export function isImageAttachment(meta = {}) {
  return clean(meta.type).startsWith("image/") || /\.(png|jpe?g|webp)$/i.test(clean(meta.name));
}

async function loadFirestoreChunks(meta) {
  if (!meta.complaintId) throw new Error("Complaint reference is missing for this attachment.");
  const snap = await getDocs(query(
    collection(db, "complaints", meta.complaintId, "attachmentChunks"),
    orderBy("index", "asc")
  ));
  if (snap.empty) throw new Error("Attachment data was not found for this complaint.");
  const parts = snap.docs.map((item) => base64ToBytes(clean(item.data()?.payload)));
  return new Blob([joinBytes(parts)], { type: meta.type || "application/octet-stream" });
}

async function getLegacySupabase() {
  // Supabase is only needed for attachments created by older project revisions.
  // Loading it lazily prevents a third-party CDN failure from stopping the entire
  // student tracklist module (including complaint records) from starting.
  const { supabase } = await import("../supabase/supabase-config.js");
  return supabase;
}

async function loadLegacySupabase(meta) {
  if (meta.directUrl) {
    const response = await fetch(meta.directUrl, { credentials: "omit" });
    if (!response.ok) throw new Error(`Attachment server returned ${response.status}.`);
    return response.blob();
  }
  if (!meta.path || !meta.bucket) throw new Error("Legacy attachment location is incomplete.");
  const supabase = await getLegacySupabase();
  const { data, error } = await supabase.storage.from(meta.bucket).download(meta.path);
  if (error || !data) throw new Error(error?.message || "Legacy attachment could not be downloaded.");
  return data;
}

export async function loadComplaintAttachmentBlob(complaint = {}) {
  const meta = complaintAttachmentMeta(complaint);
  if (!meta.path && !meta.directUrl && !meta.name) throw new Error("No attachment was submitted.");
  if (meta.bucket === "firestore-chunks" || meta.path === meta.complaintId) {
    return { meta, blob: await loadFirestoreChunks(meta), source: "firestore-chunks" };
  }
  return { meta, blob: await loadLegacySupabase(meta), source: "legacy" };
}

export function downloadBlob(blob, filename = "attachment") {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = clean(filename) || "attachment";
  anchor.rel = "noopener";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export async function prepareComplaintFeedbackPhoto(file) {
  if (!["image/jpeg", "image/png", "image/webp"].includes(file.type) || file.size > 10 * 1024 * 1024)
    throw new Error("Choose a JPEG, PNG, or WebP photo up to 10 MB.");
  const photo = new Image();
  const url = URL.createObjectURL(file);
  try {
    photo.src = url;
    await photo.decode();
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d");
    let scale = Math.min(1, 1440 / Math.max(photo.naturalWidth, photo.naturalHeight));
    for (let attempt = 0; attempt < 5; attempt++, scale *= 0.72) {
      canvas.width = Math.max(1, Math.round(photo.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(photo.naturalHeight * scale));
      context.fillStyle = "#fff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(photo, 0, 0, canvas.width, canvas.height);
      const image = canvas.toDataURL("image/jpeg", 0.82).split(",", 2)[1];
      if (image?.length && image.length <= 327680) return image;
    }
    throw new Error("This photo could not be resized. Choose a smaller image.");
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function appendComplaintFeedbackPhoto(container, complaintId, photoId) {
  if (typeof photoId !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(photoId)) return;
  const button = document.createElement("button");
  button.type = "button";
  button.className = "complaint-proof-button";
  button.textContent = "View proof photo";
  const status = document.createElement("span");
  status.setAttribute("role", "status");
  button.addEventListener("click", async () => {
    button.disabled = true;
    status.textContent = "";
    try {
      const result = await getDoc(doc(db, "complaints", complaintId, "feedbackPhotos", photoId));
      const image = result.data()?.image;
      if (typeof image !== "string" || image.length > 327680 || !/^[A-Za-z0-9+/]+={0,2}$/.test(image))
        throw new Error("Photo unavailable.");
      const preview = new Image();
      preview.className = "complaint-proof-image";
      preview.alt = "Photo attached by USC as proof of complaint resolution";
      preview.src = "data:image/jpeg;base64," + image;
      button.replaceWith(preview);
    } catch {
      status.textContent = "The photo could not be loaded. Try again.";
      button.disabled = false;
    }
  });
  container.append(button, status);
}
