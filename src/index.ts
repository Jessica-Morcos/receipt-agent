import "dotenv/config";
import { scanReceipt } from "./scanner";
import { ReceiptItem } from "./types";
import * as path from "path";

const imagePath = process.argv[2];

if (!imagePath) {
  console.log("Usage: pnpm start <path-to-receipt-image>");
  console.log("Example: pnpm start receipts/myreceipt.jpg");
  process.exit(1);
}

function formatPrice(value: number | null): string {
  if (value === null || value === undefined) return "N/A";
  return `$${Number(value).toFixed(2)}`;
}

function mimeTypeForImage(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === ".png") return "image/png";
  if (ext === ".gif") return "image/gif";
  if (ext === ".webp") return "image/webp";
  return "image/jpeg";
}

async function main() {
  console.log(`\n🧾 Scanning receipt: ${imagePath}\n`);

  const receipt = await scanReceipt(imagePath, mimeTypeForImage(imagePath));

  console.log("─".repeat(40));
  console.log(`🧾 ${receipt.merchant ?? "Unknown Merchant"}`);
  console.log(`   Date: ${receipt.date ?? "Unknown"}`);
  console.log("─".repeat(40));

  if (receipt.items && receipt.items.length > 0) {
    console.log("Items:");
    receipt.items.forEach((item: ReceiptItem) => {
      const qty = item.quantity !== 1 ? `x${item.quantity}  ` : "     ";
      console.log(`  ${qty}${item.name.padEnd(25)} ${formatPrice(item.price)}`);
    });
  } else {
    console.log("  No line items found.");
  }

  console.log("─".repeat(40));
  console.log(`  ${"Subtotal".padEnd(29)} ${formatPrice(receipt.subtotal)}`);
  console.log(`  ${"Tax".padEnd(29)} ${formatPrice(receipt.tax)}`);
  console.log("─".repeat(40));
  console.log(`💰 ${"Total".padEnd(29)} ${formatPrice(receipt.total)}`);
  console.log("─".repeat(40));
  console.log("\n✅ Done\n");
}

main().catch((err) => {
  console.error("Error:", err.message);
  process.exit(1);
});
