import Anthropic from '@anthropic-ai/sdk';
import { Category } from './types';

const client = new Anthropic();

const VALID_CATEGORIES: Category[] = [
  'Food & Drink',
  'Groceries',
  'Transport',
  'Shopping',
  'Entertainment',
  'Health',
  'Bills & Utilities',
  'Other',
];

export async function categorizeItems(
  items: Array<{ name: string }>
): Promise<Category[]> {
  if (items.length === 0) return [];

  const names = items.map((i, idx) => `${idx + 1}. ${i.name}`).join('\n');

  const response = await client.messages.create({
    model: 'claude-sonnet-4-5',
    max_tokens: 512,
    messages: [
      {
        role: 'user',
        content: `Categorize each of these purchase items into exactly one of these categories:\nFood & Drink, Groceries, Transport, Shopping, Entertainment, Health, Bills & Utilities, Other\n\nReturn ONLY a JSON array of category strings in the same order as the input. No explanation.\n\n${names}`,
      },
    ],
  });

  const raw = response.content[0].type === 'text' ? response.content[0].text.trim() : '[]';
  const cleaned = raw.replace(/^```(?:json)?\n?/, '').replace(/\n?```$/, '');

  try {
    const parsed = JSON.parse(cleaned) as string[];
    return items.map((_, idx) => {
      const cat = parsed[idx];
      return VALID_CATEGORIES.includes(cat as Category)
        ? (cat as Category)
        : 'Other';
    });
  } catch {
    return items.map(() => 'Other');
  }
}
