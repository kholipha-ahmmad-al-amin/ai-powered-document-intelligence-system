// Shared types for the Document Intelligence System.
// No secret, token or credential belongs in this file.

export interface LineItem {
  description: string;
  quantity: number | null;
  unit_price: number | null;
  amount: number | null;
}

export interface ExtractedInvoice {
  invoice_number: string | null;
  invoice_date: string | null;
  supplier_name: string | null;
  customer_name: string | null;
  subtotal: number | null;
  tax: number | null;
  total: number | null;
  currency: string | null;
  line_items: LineItem[];
  confidence: number;
  missing_fields: string[];
}

export interface ValidationError {
  code: string;
  field: string | null;
  message: string;
  severity: "error" | "warning";
}

export interface DocumentRecord {
  id: string;
  filename: string;
  mime_type: string;
  size_bytes: number;
  status: "uploaded" | "processing" | "completed" | "needs_review" | "failed";
  extracted_text: string | null;
  extracted_json: ExtractedInvoice | null;
  validation_errors: ValidationError[];
  created_at: string;
  updated_at: string;
}

export interface QueueMessage {
  document_id: string;
  filename: string;
  mime_type: string;
  r2_key: string | null;
  text_fallback: string | null;
  page: number;
  page_count: number;
}
