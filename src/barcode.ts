import Anthropic from '@anthropic-ai/sdk';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import {
  BarcodeFormat,
  BinaryBitmap,
  DecodeHintType,
  HybridBinarizer,
  MultiFormatReader,
  RGBLuminanceSource,
} from '@zxing/library';
import { Category } from './types';

const client = new Anthropic({
  maxRetries: 0,
  timeout: 30_000,
});

type SupportedImageMediaType = 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp';

export interface BarcodeProduct {
  name: string;
  category?: Category;
  suggestedPrice?: number;
}

function getSupportedImageMediaType(mimeType: string): SupportedImageMediaType | null {
  switch (mimeType) {
    case 'image/jpeg':
    case 'image/jpg':
      return 'image/jpeg';
    case 'image/png':
      return 'image/png';
    case 'image/gif':
      return 'image/gif';
    case 'image/webp':
      return 'image/webp';
    default:
      return null;
  }
}

export function normalizeBarcodeInput(text: string): string {
  const compactDigits = text.replace(/\D/g, '');
  const normalized = normalizeBarcode(compactDigits);
  if (normalized) return normalized;

  const likelyUpcOrEan = compactDigits.match(/\d{8,14}/)?.[0];
  if (likelyUpcOrEan) return normalizeBarcode(likelyUpcOrEan) ?? likelyUpcOrEan;

  return text.match(/\d{6,14}/)?.[0] ?? '';
}

function imageToGrayscale(imagePath: string, rotation: number): { width: number; height: number; pixels: Uint8ClampedArray } {
  const args = [
    imagePath,
    '-auto-orient',
    '-rotate',
    String(rotation),
    '-resize',
    '2200x2200>',
    '-colorspace',
    'Gray',
    '-depth',
    '8',
    'pgm:-',
  ];
  const buffer = execFileSync('magick', args, { maxBuffer: 20 * 1024 * 1024 });

  let offset = 0;
  function readToken(): string {
    while (offset < buffer.length) {
      const char = String.fromCharCode(buffer[offset]);
      if (/\s/.test(char)) {
        offset += 1;
        continue;
      }
      if (char === '#') {
        while (offset < buffer.length && buffer[offset] !== 10) offset += 1;
        continue;
      }
      break;
    }

    const start = offset;
    while (offset < buffer.length && !/\s/.test(String.fromCharCode(buffer[offset]))) {
      offset += 1;
    }
    return buffer.toString('ascii', start, offset);
  }

  const magic = readToken();
  const width = Number(readToken());
  const height = Number(readToken());
  const maxValue = Number(readToken());
  while (offset < buffer.length && /\s/.test(String.fromCharCode(buffer[offset]))) offset += 1;

  if (magic !== 'P5' || !width || !height || maxValue !== 255) {
    throw new Error('Could not prepare image for barcode decoding.');
  }

  return {
    width,
    height,
    pixels: new Uint8ClampedArray(buffer.subarray(offset, offset + width * height)),
  };
}

function readBarcodeWithZXing(imagePath: string): string | null {
  const hints = new Map();
  hints.set(DecodeHintType.TRY_HARDER, true);
  hints.set(DecodeHintType.POSSIBLE_FORMATS, [
    BarcodeFormat.UPC_A,
    BarcodeFormat.UPC_E,
    BarcodeFormat.EAN_13,
    BarcodeFormat.EAN_8,
    BarcodeFormat.CODE_128,
  ]);

  for (const rotation of [0, 90, -90, 180]) {
    try {
      const { width, height, pixels } = imageToGrayscale(imagePath, rotation);
      const source = new RGBLuminanceSource(pixels, width, height);
      const bitmap = new BinaryBitmap(new HybridBinarizer(source));
      const result = new MultiFormatReader().decode(bitmap, hints);
      const barcode = normalizeBarcodeInput(result.getText());
      if (barcode) {
        console.log(`[barcode] ZXing decoded ${barcode} at rotation ${rotation}`);
        return barcode;
      }
    } catch {
      // Try the next orientation.
    }
  }

  return null;
}

function isValidUpcA(digits: string): boolean {
  if (!/^\d{12}$/.test(digits)) return false;

  let sum = 0;
  for (let i = 0; i < 11; i += 1) {
    sum += Number(digits[i]) * (i % 2 === 0 ? 3 : 1);
  }
  return String((10 - (sum % 10)) % 10) === digits[11];
}

function isValidEan13(digits: string): boolean {
  if (!/^\d{13}$/.test(digits)) return false;

  let sum = 0;
  for (let i = 0; i < 12; i += 1) {
    sum += Number(digits[i]) * (i % 2 === 0 ? 1 : 3);
  }
  return String((10 - (sum % 10)) % 10) === digits[12];
}

function normalizeBarcode(digits: string): string | null {
  if (isValidUpcA(digits) || isValidEan13(digits)) return digits;

  if (digits.length === 13 && isValidUpcA(digits.slice(1))) return digits.slice(1);

  if (digits.length === 13 || digits.length === 14) {
    for (let i = 0; i < digits.length; i += 1) {
      const candidate = digits.slice(0, i) + digits.slice(i + 1);
      if (isValidUpcA(candidate) || isValidEan13(candidate)) {
        console.warn(`[barcode] corrected ${digits} to ${candidate}`);
        return candidate;
      }
    }
  }

  return null;
}

export async function readBarcode(imagePath: string, mimeType: string): Promise<string> {
  const absolutePath = path.resolve(imagePath);
  const mediaType = getSupportedImageMediaType(mimeType);

  if (!mediaType) {
    throw new Error(`Unsupported format "${mimeType}". Please upload a JPG, PNG, GIF, or WebP image.`);
  }

  const imageData = fs.readFileSync(absolutePath).toString('base64');

  const zxingBarcode = readBarcodeWithZXing(absolutePath);
  if (zxingBarcode) return zxingBarcode;

  console.log(`[barcode] asking Claude to read ${path.basename(absolutePath)} as ${mediaType}`);
  const response = await client.messages.create({
    model: 'claude-sonnet-4-5',
    max_tokens: 64,
    messages: [
      {
        role: 'user',
        content: [
          {
            type: 'image',
            source: { type: 'base64', media_type: mediaType, data: imageData },
          },
          {
            type: 'text',
            text: 'Read the UPC/EAN barcode number in this image. The barcode or digits may be rotated sideways. Return ONLY the complete barcode digits as plain text, with no spaces or explanation.',
          },
        ],
      },
    ],
  }, {
    timeout: 30_000,
  });

  const text = response.content[0].type === 'text' ? response.content[0].text.trim() : '';
  console.log(`[barcode] Claude raw response: ${text || '(empty)'}`);
  const barcode = normalizeBarcodeInput(text);
  if (!barcode) console.warn('[barcode] Claude response without barcode digits:', text);
  if (!barcode) throw new Error('Could not read a barcode from this image. Try a clearer, closer photo.');
  return barcode;
}

function categoryFromOpenFoodFacts(product: {
  categories?: string;
  categories_tags?: string[];
  main_category?: string;
}): Category {
  const categoryText = [
    product.main_category,
    product.categories,
    ...(product.categories_tags ?? []),
  ].filter(Boolean).join(' ').toLowerCase();

  if (categoryText.includes('supplement') || categoryText.includes('vitamin') || categoryText.includes('pharm')) {
    return 'Health';
  }

  if (
    categoryText.includes('beverage') ||
    categoryText.includes('drink') ||
    categoryText.includes('coffee') ||
    categoryText.includes('tea') ||
    categoryText.includes('juice') ||
    categoryText.includes('soda')
  ) {
    return 'Food & Drink';
  }

  return 'Groceries';
}

async function fetchWithTimeout(url: string, ms = 10_000): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await fetch(url, { signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function lookupPrice(barcode: string): Promise<number | undefined> {
  try {
    const res = await fetchWithTimeout(
      `https://prices.openfoodfacts.org/api/v1/prices?product_code=${barcode}&order_by=-date&size=10`
    );
    const data = (await res.json()) as {
      items?: Array<{ price: number; currency: string }>;
    };
    const cadOrUsd = (data.items ?? []).filter(
      (p) => p.currency === 'CAD' || p.currency === 'USD'
    );
    const prices = (cadOrUsd.length > 0 ? cadOrUsd : (data.items ?? []))
      .map((p) => p.price)
      .filter((p) => p > 0);
    if (prices.length === 0) return undefined;
    // median of up to 10 recent prices
    const sorted = [...prices].sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)];
  } catch {
    return undefined;
  }
}

export async function lookupBarcode(barcode: string): Promise<BarcodeProduct> {
  try {
    const res = await fetchWithTimeout(
      `https://world.openfoodfacts.org/api/v0/product/${barcode}.json`
    );
    const data = (await res.json()) as {
      product?: {
        product_name?: string;
        categories?: string;
        categories_tags?: string[];
        main_category?: string;
      };
    };
    if (data.product?.product_name) {
      const suggestedPrice = await lookupPrice(barcode);
      return {
        name: data.product.product_name,
        category: categoryFromOpenFoodFacts(data.product),
        suggestedPrice,
      };
    }
  } catch {
    // fall through
  }
  return { name: `Unknown Product (${barcode})` };
}
