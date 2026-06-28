#!/bin/bash
set -e

cd "$(dirname "$0")"

echo ""
echo "=== Step 1: Installing dependencies ==="
npm install

echo ""
echo "=== Step 2: Building web app ==="
npx tsc -b
npx vite build

echo ""
echo "=== Step 3: Adding iOS platform ==="
npx cap add ios

echo ""
echo "=== Step 4: Syncing web assets to iOS ==="
npx cap sync ios

echo ""
echo "=== Step 5: Opening Xcode ==="
npx cap open ios

echo ""
echo "Done! Xcode should be open with the project loaded."
echo "Press Cmd+R or click the Play button to build and run."
