#!/usr/bin/env python3
"""Generate the labeled evaluation dataset: 10 sample invoices.

Formats: PDF, PNG image, XLSX, CSV, plus one poor-quality scan and
one corrupted file. Ground truth is written to ground_truth.json.
Run: python3 evaluation/generate_samples.py
"""
import csv
import json
import os
from pathlib import Path

from openpyxl import Workbook
from PIL import Image, ImageDraw, ImageFont
from reportlab.lib.pagesizes import A4
from reportlab.pdfgen import canvas

OUT = Path(__file__).resolve().parent / "samples"
OUT.mkdir(parents=True, exist_ok=True)

INVOICES = [
    {"id": "INV-2026-001", "date": "2026-11-15", "supplier": "Dhaka Traders Ltd", "customer": "Care Guide BD", "currency": "BDT", "items": [("Office Chair", 2, 500.00), ("Desk Lamp", 1, 500.00)], "tax_rate": 0.10, "kind": "pdf", "note": "clean pdf"},
    {"id": "INV-2026-002", "date": "2026-11-16", "supplier": "Chittagong Foods Ltd", "customer": "Care Guide BD", "currency": "BDT", "items": [("Rice 25kg", 10, 120.00), ("Cooking Oil 5L", 4, 450.00)], "tax_rate": 0.05, "kind": "pdf", "note": "clean pdf, two pages of items"},
    {"id": "INV-2026-003", "date": "2026-11-17", "supplier": "Sylhet Textiles", "customer": "Care Guide BD", "currency": "BDT", "items": [("Cotton Fabric", 20, 150.00), ("Thread Roll", 5, 80.00)], "tax_rate": 0.10, "kind": "png", "note": "image invoice"},
    {"id": "INV-2026-004", "date": "2026-11-18", "supplier": "Khulna Electronics", "customer": "Care Guide BD", "currency": "BDT", "items": [("LED Bulb", 50, 120.00), ("Extension Board", 10, 350.00)], "tax_rate": 0.10, "kind": "xlsx", "note": "spreadsheet invoice"},
    {"id": "INV-2026-005", "date": "2026-11-19", "supplier": "Rajshahi Agro", "customer": "Care Guide BD", "currency": "BDT", "items": [("Fertilizer Bag", 8, 900.00), ("Seed Pack", 20, 120.00)], "tax_rate": 0.10, "kind": "csv", "note": "csv invoice"},
    {"id": "INV-2026-006", "date": "2026-11-20", "supplier": "Barisal Pharma", "customer": "Care Guide BD", "currency": "BDT", "items": [("Paracetamol Box", 100, 45.00), ("Vitamin Syrup", 20, 120.00)], "tax_rate": 0.05, "kind": "png-poor", "note": "poor quality scan, low contrast"},
    {"id": "INV-2026-001", "date": "2026-11-15", "supplier": "Dhaka Traders Ltd", "customer": "Care Guide BD", "currency": "BDT", "items": [("Office Chair", 2, 500.00), ("Desk Lamp", 1, 500.00)], "tax_rate": 0.10, "kind": "pdf", "note": "duplicate of INV-2026-001"},
    {"id": "INV-2026-008", "date": "2026-11-21", "supplier": "Mymensingh Furniture", "customer": "Care Guide BD", "currency": "BDT", "items": [("Wooden Table", 2, 4000.00), ("Chair Set", 1, 2500.00)], "tax_rate": 0.10, "kind": "pdf", "note": "total mismatch, total is wrong on purpose", "total_override": 12000.00},
    {"id": "INV-2026-009", "date": "2026-11-22", "supplier": "Rangpur IT", "customer": "Care Guide BD", "currency": "BDT", "items": [("Keyboard", 5, 800.00), ("Mouse", 5, 400.00)], "tax_rate": None, "kind": "csv", "note": "missing tax field"},
    {"id": "INV-2026-010", "date": "2026-11-23", "supplier": "Unknown", "customer": "Care Guide BD", "currency": "BDT", "items": [], "tax_rate": 0.10, "kind": "corrupt", "note": "corrupted pdf, truncated bytes"},
]

def amounts(inv):
    subtotal = sum(q * p for _, q, p in inv["items"])
    tax = round(subtotal * inv["tax_rate"], 2) if inv.get("tax_rate") is not None else None
    total = inv.get("total_override", round(subtotal + (tax or 0), 2))
    return subtotal, tax, total

def text_block(inv):
    subtotal, tax, total = amounts(inv)
    lines = [
        f"Invoice Number: {inv['id']}",
        f"Invoice Date: {inv['date']}",
        f"Supplier: {inv['supplier']}",
        f"Customer: {inv['customer']}",
        f"Currency: {inv['currency']}",
    ]
    for desc, qty, price in inv["items"]:
        lines.append(f"{qty} x {desc} - {qty * price:.2f}")
    lines.append(f"Subtotal: {subtotal:.2f}")
    if tax is not None:
        lines.append(f"Tax: {tax:.2f}")
    lines.append(f"Total: {total:.2f}")
    return "\n".join(lines), subtotal, tax, total

def make_pdf(path, inv):
    text, _, _, _ = text_block(inv)
    c = canvas.Canvas(str(path), pagesize=A4)
    y = 800
    for line in text.split("\n"):
        c.drawString(60, y, line)
        y -= 20
    c.showPage()
    c.drawString(60, 800, "Page 2: terms and conditions apply.")
    c.drawString(60, 780, "Payment within 30 days.")
    c.save()

def make_png(path, inv, poor=False):
    text, _, _, _ = text_block(inv)
    img = Image.new("RGB", (900, 600), "white")
    d = ImageDraw.Draw(img)
    try:
        font = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", 18)
    except Exception:
        font = ImageFont.load_default()
    fill = (180, 180, 180) if poor else (0, 0, 0)
    y = 20
    for line in text.split("\n"):
        d.text((20, y), line, fill=fill, font=font)
        y += 30
    if poor:
        for x in range(0, 900, 7):
            for yy in range(0, 600, 11):
                if (x + yy) % 23 == 0:
                    d.point((x, yy), fill=(220, 220, 220))
    img.save(str(path))

def make_xlsx(path, inv):
    _, subtotal, tax, total = text_block(inv)
    wb = Workbook()
    ws = wb.active
    ws.append(["Invoice Number", inv["id"]])
    ws.append(["Invoice Date", inv["date"]])
    ws.append(["Supplier", inv["supplier"]])
    ws.append(["Customer", inv["customer"]])
    ws.append(["Currency", inv["currency"]])
    ws.append(["Description", "Quantity", "Unit Price", "Amount"])
    for desc, qty, price in inv["items"]:
        ws.append([desc, qty, price, qty * price])
    ws.append(["Subtotal", subtotal])
    if tax is not None:
        ws.append(["Tax", tax])
    ws.append(["Total", total])
    wb.save(str(path))

def make_csv(path, inv):
    _, subtotal, tax, total = text_block(inv)
    with open(path, "w", newline="") as f:
        w = csv.writer(f)
        w.writerow(["Invoice Number", inv["id"]])
        w.writerow(["Invoice Date", inv["date"]])
        w.writerow(["Supplier", inv["supplier"]])
        w.writerow(["Customer", inv["customer"]])
        w.writerow(["Currency", inv["currency"]])
        w.writerow(["Description", "Quantity", "Unit Price", "Amount"])
        for desc, qty, price in inv["items"]:
            w.writerow([desc, qty, price, qty * price])
        w.writerow(["Subtotal", subtotal])
        if tax is not None:
            w.writerow(["Tax", tax])
        w.writerow(["Total", total])

def main():
    truth = []
    for i, inv in enumerate(INVOICES, start=1):
        stem = f"sample-{i:02d}-{inv['id'].lower()}"
        text, subtotal, tax, total = text_block(inv)
        kind = inv["kind"]
        if kind == "pdf":
            fname = f"{stem}.pdf"
            make_pdf(OUT / fname, inv)
        elif kind == "png":
            fname = f"{stem}.png"
            make_png(OUT / fname, inv)
        elif kind == "png-poor":
            fname = f"{stem}-poor-scan.png"
            make_png(OUT / fname, inv, poor=True)
        elif kind == "xlsx":
            fname = f"{stem}.xlsx"
            make_xlsx(OUT / fname, inv)
        elif kind == "csv":
            fname = f"{stem}.csv"
            make_csv(OUT / fname, inv)
        elif kind == "corrupt":
            fname = f"{stem}-corrupt.pdf"
            (OUT / fname).write_bytes(b"%PDF-1.7 truncated file, no xref, no pages")
            text = ""
        else:
            raise ValueError(kind)
        # Text layer used by the local evaluation runner. In production
        # this text comes from Workers AI toMarkdown, not from a sidecar.
        (OUT / f"{stem}.txt").write_text(text, encoding="utf-8")
        truth.append({
            "file": fname,
            "text_file": f"{stem}.txt",
            "invoice_number": inv["id"] if kind != "corrupt" else None,
            "invoice_date": inv["date"] if kind != "corrupt" else None,
            "supplier_name": inv["supplier"] if kind != "corrupt" else None,
            "customer_name": inv["customer"] if kind != "corrupt" else None,
            "subtotal": subtotal if kind != "corrupt" else None,
            "tax": tax if kind != "corrupt" else None,
            "total": total if kind != "corrupt" else None,
            "currency": inv["currency"] if kind != "corrupt" else None,
            "line_item_count": len(inv["items"]),
            "note": inv["note"],
            "expect": "failed" if kind == "corrupt" else ("needs_review" if i in (7, 8, 9) else "completed"),
        })
    (OUT.parent / "ground_truth.json").write_text(json.dumps(truth, indent=2), encoding="utf-8")
    print(f"Wrote {len(truth)} samples to {OUT}")
    for t in truth:
        print(t["file"], "| expect:", t["expect"], "|", t["note"])

if __name__ == "__main__":
    main()
