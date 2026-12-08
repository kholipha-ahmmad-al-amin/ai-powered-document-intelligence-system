import { useEffect, useState } from "react";
import { listDocuments, uploadDocuments, getDocument, correctDocument, reprocessDocument, searchDocuments } from "./api.js";

function Field({ label, value }) {
  return (
    <p className="field">
      <strong>{label}: </strong>
      {value === null || value === undefined || value === "" ? "Not found" : String(value)}
    </p>
  );
}

export default function App() {
  const [docs, setDocs] = useState([]);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(null);
  const [message, setMessage] = useState("");
  const [edit, setEdit] = useState(null);

  async function refresh(q = "") {
    try {
      const data = await listDocuments(q);
      setDocs(data.documents || []);
    } catch {
      setMessage("API is not reachable. Run the Worker locally with wrangler dev first.");
    }
  }

  useEffect(() => {
    refresh();
  }, []);

  async function onUpload(event) {
    const files = Array.from(event.target.files || []);
    if (files.length === 0) return;
    setMessage(`Uploading ${files.length} file(s)...`);
    try {
      await uploadDocuments(files);
      setMessage("Upload complete. Processing runs in the background queue.");
      await refresh();
    } catch {
      setMessage("Upload failed. Check that the Worker is running.");
    }
  }

  async function onSelect(id) {
    const doc = await getDocument(id);
    setSelected(doc);
    setEdit(doc.extracted_json || null);
  }

  async function onSearch() {
    if (!query.trim()) {
      await refresh();
      return;
    }
    const data = await searchDocuments(query);
    setDocs(data.documents || []);
    setMessage(`Search mode: ${data.mode || "keyword"}`);
  }

  async function onSaveCorrection() {
    if (!selected || !edit) return;
    const result = await correctDocument(selected.id, edit);
    setMessage(`Correction saved. New status: ${result.status}`);
    await onSelect(selected.id);
    await refresh();
  }

  async function onReprocess(id) {
    await reprocessDocument(id);
    setMessage("Job sent to the queue again.");
    await refresh();
  }

  return (
    <div className="app">
      <header className="app-header">
        <div className="header-inner">
        <h1>Document Intelligence</h1>
        <p>Upload invoices, check extraction, correct errors, search processed documents.</p>
        </div>
      </header>
      <main className="app-main">
        <section className="top-row">
        <div className="card upload-card">
          <h2>Upload documents</h2>
          <p>Accepted: PDF, JPG, PNG, TIFF, XLSX, XLS, CSV. Multiple files at once.</p>
          <input type="file" multiple accept=".pdf,.jpg,.jpeg,.png,.tiff,.xlsx,.xls,.csv" onChange={onUpload} />
          {message && <p className="message">{message}</p>}
        </div>

        <div className="card search-card">
          <h2>Search</h2>
          <div className="search-controls">
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Supplier, invoice number or keyword" />
            <button onClick={onSearch}>Search</button>
            <button className="secondary" onClick={() => { setQuery(""); refresh(); }}>Clear</button>
          </div>
        </div>

        </section>

        <div className="card documents-card">
          <h2>Documents ({docs.length})</h2>
          <div className="table-wrap"><table className="docs-table">
            <thead>
              <tr><th>File</th><th>Invoice</th><th>Supplier</th><th>Total</th><th>Status</th><th>Actions</th></tr>
            </thead>
            <tbody>
              {docs.map((d) => (
                <tr key={d.id}>
                  <td className="cell-file" data-label="File">{d.filename}</td>
                  <td data-label="Invoice">{d.invoice_number || "Not found"}</td>
                  <td data-label="Supplier">{d.supplier_name || "Not found"}</td>
                  <td data-label="Total">{d.total ?? "Not found"}</td>
                  <td data-label="Status"><span className={`badge ${d.status}`}>{d.status}</span></td>
                  <td className="cell-actions" data-label="Actions">
                    <button onClick={() => onSelect(d.id)}>Inspect</button>
                    {d.status === "failed" && <button className="secondary" onClick={() => onReprocess(d.id)}>Reprocess</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table></div>
          {docs.length === 0 && <p>No documents yet. Upload a sample invoice to start.</p>}
        </div>

        {selected && (
          <div className="card inspect-card">
            <h2>Inspect: {selected.filename}</h2>
            <p>Status: <span className={`badge ${selected.status}`}>{selected.status}</span></p>
            {selected.validation_errors && selected.validation_errors.length > 0 && (
              <div>
                <h3>Validation errors</h3>
                <ul>
                  {selected.validation_errors.map((e, i) => (
                    <li key={i} className="error">{e.code}: {e.message}</li>
                  ))}
                </ul>
              </div>
            )}
            {edit && (
              <div className="grid">
                <div className="inspect-extracted">
                  <h3>Extracted fields</h3>
                  <Field label="Invoice number" value={edit.invoice_number} />
                  <Field label="Invoice date" value={edit.invoice_date} />
                  <Field label="Supplier" value={edit.supplier_name} />
                  <Field label="Customer" value={edit.customer_name} />
                  <Field label="Currency" value={edit.currency} />
                  <Field label="Subtotal" value={edit.subtotal} />
                  <Field label="Tax" value={edit.tax} />
                  <Field label="Total" value={edit.total} />
                  <Field label="Confidence" value={edit.confidence} />
                  <h3>Line items</h3>
                  <ul>
                    {(edit.line_items || []).map((it, i) => (
                      <li key={i}>{it.description} | qty {it.quantity} | amount {it.amount}</li>
                    ))}
                  </ul>
                </div>
                <div className="inspect-correct">
                  <h3>Correct values</h3>
                  <label>Invoice number <input value={edit.invoice_number || ""} onChange={(e) => setEdit({ ...edit, invoice_number: e.target.value })} /></label>
                  <label>Supplier <input value={edit.supplier_name || ""} onChange={(e) => setEdit({ ...edit, supplier_name: e.target.value })} /></label>
                  <label>Subtotal <input type="number" step="0.01" value={edit.subtotal ?? ""} onChange={(e) => setEdit({ ...edit, subtotal: Number(e.target.value) })} /></label>
                  <label>Tax <input type="number" step="0.01" value={edit.tax ?? ""} onChange={(e) => setEdit({ ...edit, tax: Number(e.target.value) })} /></label>
                  <label>Total <input type="number" step="0.01" value={edit.total ?? ""} onChange={(e) => setEdit({ ...edit, total: Number(e.target.value) })} /></label>
                  <button onClick={onSaveCorrection}>Save correction</button>
                </div>
              </div>
            )}
            {selected.history && (
              <div>
                <h3>Processing history</h3>
                <ul>
                  {selected.history.map((h) => (
                    <li key={h.id}>{h.created_at} | {h.step} | {h.detail}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
      </main>
    </div>
  );
}
