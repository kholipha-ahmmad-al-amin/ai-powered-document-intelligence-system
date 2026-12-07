#!/bin/bash
# Record a walkthrough of the working application.
# Usage: bash scripts/record_walkthrough.sh [output.mp4]
# Records the screen with ffmpeg. Start the app first:
#   Terminal 1: npx wrangler dev
#   Terminal 2: cd frontend && npm run dev
# Then run this script, walk through upload, inspect, correct and
# search in the browser, and press q in the ffmpeg window to stop.
# If ffmpeg screen capture is not available on this machine, use a
# phone or screen recorder instead and follow the same script below.
set -e
OUT="${1:-walkthrough.mp4}"
echo "Recording to $OUT. Press q in the ffmpeg window to stop."
echo "Walkthrough script:"
echo "  1. Open the frontend, show the empty document list."
echo "  2. Upload evaluation/samples/sample-01 to sample-05."
echo "  3. Show processing status changing to completed."
echo "  4. Open one document, show extracted fields and confidence."
echo "  5. Open sample-08, show the TOTAL_MISMATCH validation error."
echo "  6. Correct a field and save, show the new status."
echo "  7. Search for Dhaka Traders and show the result."
echo "  8. Show a failed job (sample-10) and reprocess it."
if command -v ffmpeg >/dev/null 2>&1; then
  ffmpeg -f x11grab -s 1280x800 -i :0.0 -f pulse -i default -c:v libx264 -c:a aac "$OUT" || \
  ffmpeg -f x11grab -s 1280x800 -i :0.0 -c:v libx264 "$OUT"
else
  echo "ffmpeg not found. Record with a phone or screen recorder instead."
  exit 1
fi
