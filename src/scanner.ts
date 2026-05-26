import Anthropic from '@anthropic-ai/sdk';
import * as fs from 'fs';
import * as path from 'path';
import { Receipt } from './types';

const client = new Anthropic();

const SYSTEM_PROMPT = `You are a receipt parser. Extract all data from the receipt image and return ONLY valid JSON with no markdown fences, no explanation, and no extra text. Use this exact shape:
{
  "merchant": "store name or null",
  "date": "YYYY-MM-DD or as shown or today's date",
  "items": [{ "name": "item name", "quantity": 1, "price": 0.00 }],
  "subtotal": 0.00,
  "tax": 0.00,
  "total": 0.00
}
All prices must be numbers, not strings. Use null for anything that is unclear or not present.`;

export async function scanReceipt(imagePath: string, mimeType: string): Promise<Receipt> {
  const absolutePath = path.resolve(imagePath);

  if (!fs.existsSync(absolutePath)) {
    throw new Error(`File not found: ${absolutePath}`);
  }

  const mediaType =
    mimeType === 'image/png' ? 'image/png' :
    mimeType === 'image/jpeg' || mimeType === 'image/jpg' ? 'image/jpeg' :
    null;

  if (!mediaType) {
    throw new Error(`Unsupported image format: ${mimeType}. Please upload a JPG or PNG.`);
  }

  const imageData = fs.readFileSync(absolutePath).toString('base64');

  const response = await client.messages.create({
    model: 'claude-sonnet-4-5',
    max_tokens: 1024,
    system: SYSTEM_PROMPT,
    messages: [
      {
        role: 'user',
        content: [
          {
            type: 'image',
            source: { type: 'base64', media_type: mediaType, data: imageData },
          },
          { type: 'text', text: 'Parse this receipt and return the JSON.' },
        ],
      },
    ],
  });

  const rawText =
    response.content[0].type === 'text' ? response.content[0].text : '';
  const cleaned = rawText.replace(/^```(?:json)?\n?/, '').replace(/\n?```$/, '');

  try {
    return JSON.parse(cleaned) as Receipt;
  } catch {
    console.error('Raw Claude response:', rawText);
    throw new Error('Claude returned malformed JSON — see raw response above');
  }
}
