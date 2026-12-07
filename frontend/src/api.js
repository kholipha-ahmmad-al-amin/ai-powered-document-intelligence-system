const API_BASE = import.meta.env.VITE_API_URL || "https://doc-intelligence-api.equisaas-doc-intelligence.workers.dev";

export async function listDocuments(q = "") {
  const url = q ? `${API_BASE}/api/documents?q=${encodeURIComponent(q)}` : `${API_BASE}/api/documents`;
  const res = await fetch(url);
  if (!res.ok) throw new Error("Failed to load documents");
  return res.json();
}

export async function uploadDocuments(files) {
  const form = new FormData();
  for (const file of files) form.append("files", file);
  const res = await fetch(`${API_BASE}/api/documents`, { method: "POST", body: form });
  if (!res.ok) throw new Error("Upload failed");
  return res.json();
}

export async function getDocument(id) {
  const res = await fetch(`${API_BASE}/api/documents/${id}`);
  if (!res.ok) throw new Error("Document not found");
  return res.json();
}

export async function correctDocument(id, extracted) {
  const res = await fetch(`${API_BASE}/api/documents/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ extracted }),
  });
  if (!res.ok) throw new Error("Correction failed");
  return res.json();
}

export async function reprocessDocument(id) {
  const res = await fetch(`${API_BASE}/api/documents/${id}/reprocess`, { method: "POST" });
  if (!res.ok) throw new Error("Reprocess failed");
  return res.json();
}

export async function searchDocuments(q) {
  const res = await fetch(`${API_BASE}/api/search?q=${encodeURIComponent(q)}`);
  if (!res.ok) throw new Error("Search failed");
  return res.json();
}
