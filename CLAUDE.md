# Receipt Agent

CLI agent that scans receipt photos using Claude Vision and prints a structured expense report.

## Commands

```bash
pnpm start receipts/myreceipt.jpg   # scan a receipt
pnpm build                           # compile TypeScript to dist/
```

## Setup

1. Copy `.env.example` to `.env` and add your Anthropic API key
2. Run `pnpm install`
3. Drop receipt images (jpg or png) into `receipts/`
4. Run `pnpm start receipts/<filename>`

## Project structure

- `src/index.ts` — CLI entry point, reads image path from argv, prints formatted report
- `src/scanner.ts` — Claude Vision call, base64 encodes image, returns ParsedReceipt
- `src/types.ts` — ReceiptItem and ParsedReceipt interfaces

## Model

Uses `claude-sonnet-4-20250514` for vision parsing.

## Out of scope (not built yet)

- Blockchain / GOAT Network integration
- Web UI
- Database storage
- Batch processing
