import 'dotenv/config';
import express from 'express';
import multer from 'multer';
import * as fs from 'fs';
import { execFileSync } from 'child_process';
import { scanReceipt } from './scanner';
import { normalizeBarcodeInput, readBarcode, lookupBarcode } from './barcode';
import { categorizeItems } from './categorizer';
import {
  addItems,
  addSavingsGoal,
  loadBudgets,
  loadExpenses,
  loadFinanceProfile,
  loadPriceBook,
  removeSavingsGoal,
  removeItem,
  clearAll,
  setBudget,
  updateFinanceProfile,
  updateSavingsGoal,
  upsertPriceBookEntry,
} from './storage';
import { Category, CategorySummary, ExpenseItem, PriceBookEntry } from './types';

const app = express();
const upload = multer({ dest: 'uploads/' });

app.use(express.json());
app.use(express.static('public'));

function deleteFile(filePath: string) {
  try { fs.unlinkSync(filePath); } catch { /* ignore */ }
}

function isHeicFile(filePath: string): boolean {
  const header = fs.readFileSync(filePath, { encoding: 'latin1', flag: 'r' }).slice(0, 64);
  return /ftyp(heic|heix|hevc|hevx|mif1|msf1)/.test(header);
}

function imageDimensions(filePath: string): { width: number; height: number } | null {
  try {
    const output = execFileSync('sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', filePath], {
      encoding: 'utf8',
      stdio: 'pipe',
    });
    const width = Number(output.match(/pixelWidth:\s*(\d+)/)?.[1]);
    const height = Number(output.match(/pixelHeight:\s*(\d+)/)?.[1]);
    return width && height ? { width, height } : null;
  } catch {
    return null;
  }
}

function rotateImageForBarcode(filePath: string): string | undefined {
  const dimensions = imageDimensions(filePath);
  if (!dimensions || dimensions.width >= dimensions.height) return undefined;

  const outputPath = `${filePath}.rotated.jpg`;
  try {
    execFileSync('magick', [filePath, '-rotate', '90', `jpeg:${outputPath}`], {
      stdio: 'pipe',
    });
    return outputPath;
  } catch {
    deleteFile(outputPath);
    return undefined;
  }
}

function prepareImageForVision(file: Express.Multer.File): { path: string; mimeType: string; cleanupPaths: string[] } {
  let preparedPath = file.path;
  const cleanupPaths: string[] = [];

  if (!isHeicFile(file.path)) {
    const rotatedPath = rotateImageForBarcode(preparedPath);
    if (rotatedPath) {
      preparedPath = rotatedPath;
      cleanupPaths.push(rotatedPath);
    }
    return { path: preparedPath, mimeType: file.mimetype, cleanupPaths };
  }

  const convertedPath = `${file.path}.jpg`;
  try {
    execFileSync('magick', [file.path, '-auto-orient', '-resize', '1800x1800>', `jpeg:${convertedPath}`], {
      stdio: 'pipe',
    });
    if (fs.statSync(convertedPath).size < 10_000) throw new Error('Converted image is empty');
    preparedPath = convertedPath;
    cleanupPaths.push(convertedPath);
  } catch {
    try {
      execFileSync('sips', ['-s', 'format', 'jpeg', file.path, '--out', convertedPath], {
        stdio: 'pipe',
      });
      if (fs.statSync(convertedPath).size < 10_000) throw new Error('Converted image is empty');
      preparedPath = convertedPath;
      cleanupPaths.push(convertedPath);
    } catch {
      deleteFile(convertedPath);
      throw new Error('This image is HEIC even though its filename says JPG. Please export or convert it to JPEG, then try again.');
    }
  }

  const rotatedPath = rotateImageForBarcode(preparedPath);
  if (rotatedPath) {
    preparedPath = rotatedPath;
    cleanupPaths.push(rotatedPath);
  }

  return { path: preparedPath, mimeType: 'image/jpeg', cleanupPaths };
}

function errorStatus(err: unknown): number {
  const message = (err as Error).message ?? '';
  if (
    message.startsWith('Unsupported format') ||
    message.startsWith('This image is HEIC') ||
    message.startsWith('Could not read a barcode') ||
    message.startsWith('Claude could not read a barcode') ||
    message.includes('Could not process image')
  ) {
    return 400;
  }
  return 500;
}

function buildSummary(items: ExpenseItem[]): CategorySummary[] {
  const map = new Map<Category, { total: number; count: number }>();
  for (const item of items) {
    const entry = map.get(item.category) ?? { total: 0, count: 0 };
    entry.total += item.total;
    entry.count += 1;
    map.set(item.category, entry);
  }
  return Array.from(map.entries()).map(([category, { total, count }]) => ({
    category,
    total,
    count,
  }));
}

function barcodeAliases(barcode: string): string[] {
  const aliases = new Set([barcode]);
  if (barcode.length === 13 && barcode.startsWith('0')) aliases.add(barcode.slice(1));
  if (barcode.length === 12) aliases.add(`0${barcode}`);
  return Array.from(aliases);
}

function findPriceBookEntry(barcode: string): PriceBookEntry | undefined {
  const aliases = barcodeAliases(barcode);
  return loadPriceBook().items.find((item) => aliases.includes(item.barcode));
}

function suggestedPriceForBarcode(barcode: string, name: string): { price?: number; source?: string } {
  const priceBookEntry = findPriceBookEntry(barcode);
  if (priceBookEntry) return { price: priceBookEntry.price, source: 'saved' };

  const aliases = barcodeAliases(barcode);
  const items = loadExpenses().items
    .filter((item) => item.price > 0)
    .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());

  const barcodeMatch = items.find((item) => item.barcode && aliases.includes(item.barcode));
  if (barcodeMatch) return { price: barcodeMatch.price, source: 'recent' };

  const normalizedName = name.trim().toLowerCase();
  const nameMatch = items.find((item) => item.name.trim().toLowerCase() === normalizedName);
  return { price: nameMatch?.price, source: nameMatch ? 'recent' : undefined };
}

async function barcodePayload(barcodeInput: string) {
  const barcode = normalizeBarcodeInput(barcodeInput);
  if (!barcode) throw new Error('Enter a valid barcode number.');

  const savedProduct = findPriceBookEntry(barcode);
  if (savedProduct) {
    return {
      barcode,
      name: savedProduct.name,
      category: savedProduct.category,
      suggestedPrice: savedProduct.price,
      priceSource: 'saved',
    };
  }

  const product = await lookupBarcode(barcode);
  const name = product.name;
  console.log(`[barcode] product name=${name}`);
  let category: Category = product.category ?? 'Other';
  if (!product.category) {
    try {
      [category] = await categorizeItems([{ name }]);
    } catch (err) {
      console.warn('[barcode] category fallback:', (err as Error).message);
    }
  }
  const savedSuggestion = suggestedPriceForBarcode(barcode, name);
  const suggestedPrice = savedSuggestion.price ?? product.suggestedPrice;
  const priceSource = savedSuggestion.source ?? (product.suggestedPrice ? 'open-prices' : undefined);
  return { barcode, name, category, suggestedPrice, priceSource };
}

// POST /api/scan-receipt
app.post('/api/scan-receipt', upload.single('image'), async (req, res) => {
  if (!req.file) {
    res.status(400).json({ error: 'No image uploaded' });
    return;
  }
  let cleanupPaths: string[] = [];
  try {
    const image = prepareImageForVision(req.file);
    cleanupPaths = image.cleanupPaths;
    const receipt = await scanReceipt(image.path, image.mimeType);
    const categories = await categorizeItems(receipt.items);

    const expenseItems: ExpenseItem[] = receipt.items.map((item, idx) => ({
      id: crypto.randomUUID(),
      name: item.name,
      quantity: item.quantity ?? 1,
      price: item.price,
      total: (item.quantity ?? 1) * item.price,
      category: categories[idx],
      source: 'receipt',
      merchant: receipt.merchant ?? undefined,
      date: receipt.date ?? new Date().toISOString(),
    }));

    addItems(expenseItems);
    res.json({ items: expenseItems, receipt });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  } finally {
    cleanupPaths.forEach(deleteFile);
    deleteFile(req.file.path);
  }
});

// POST /api/scan-barcode
app.post('/api/scan-barcode', upload.single('image'), async (req, res) => {
  if (!req.file) {
    res.status(400).json({ error: 'No image uploaded' });
    return;
  }
  let cleanupPaths: string[] = [];
  try {
    const stats = require('fs').statSync(req.file.path);
    console.log(`[barcode] mimetype=${req.file.mimetype} size=${stats.size} bytes originalname=${req.file.originalname}`);
    const image = prepareImageForVision(req.file);
    cleanupPaths = image.cleanupPaths;
    console.log(`[barcode] prepared image path=${image.path} mimetype=${image.mimeType}`);
    const barcode = await readBarcode(image.path, image.mimeType);
    console.log(`[barcode] decoded barcode=${barcode}`);
    res.json(await barcodePayload(barcode));
  } catch (err) {
    console.error('[barcode] scan failed:', err);
    res.status(errorStatus(err)).json({ error: (err as Error).message });
  } finally {
    cleanupPaths.forEach(deleteFile);
    deleteFile(req.file.path);
  }
});

// POST /api/lookup-barcode
app.post('/api/lookup-barcode', async (req, res) => {
  try {
    const barcode = String((req.body as { barcode?: string }).barcode ?? '');
    res.json(await barcodePayload(barcode));
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

// POST /api/add-item
app.post('/api/add-item', (req, res) => {
  try {
    const { name, quantity, price, category, source, barcode } = req.body as {
      name: string;
      quantity: number;
      price: number;
      category: Category;
      source: 'receipt' | 'barcode' | 'manual';
      barcode?: string;
    };

    if (!name?.trim()) throw new Error('Product name is required');
    if (!Number.isFinite(quantity) || quantity < 1) throw new Error('Quantity must be at least 1');
    if (!Number.isFinite(price) || price < 0) throw new Error('Price must be zero or more');

    const item: ExpenseItem = {
      id: crypto.randomUUID(),
      name: name.trim(),
      quantity,
      price,
      total: quantity * price,
      category,
      source,
      date: new Date().toISOString(),
      barcode,
    };

    addItems([item]);
    upsertPriceBookEntry(item);
    res.json({ item });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// GET /api/expenses
app.get('/api/expenses', (_req, res) => {
  try {
    const store = loadExpenses();
    res.json({ items: store.items, summary: buildSummary(store.items) });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// GET /api/budgets
app.get('/api/budgets', (_req, res) => {
  try {
    res.json(loadBudgets());
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// PUT /api/budgets/:category
app.put('/api/budgets/:category', (req, res) => {
  try {
    const category = decodeURIComponent(req.params.category) as Category;
    const amount = req.body.amount === null ? null : Number(req.body.amount);
    const validCategories: Category[] = [
      'Food & Drink',
      'Groceries',
      'Transport',
      'Shopping',
      'Entertainment',
      'Health',
      'Bills & Utilities',
      'Other',
    ];

    if (!validCategories.includes(category)) throw new Error('Invalid category');
    if (amount !== null && (!Number.isFinite(amount) || amount < 0)) {
      throw new Error('Budget must be zero or more');
    }

    setBudget(category, amount);
    res.json(loadBudgets());
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

// GET /api/finance
app.get('/api/finance', (_req, res) => {
  try {
    res.json(loadFinanceProfile());
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// PUT /api/finance
app.put('/api/finance', (req, res) => {
  try {
    const monthlyIncome = Number(req.body.monthlyIncome ?? 0);
    const plannedSavings = Number(req.body.plannedSavings ?? req.body.monthlySavings ?? 0);
    if (!Number.isFinite(monthlyIncome) || monthlyIncome < 0) throw new Error('Income must be zero or more');
    if (!Number.isFinite(plannedSavings) || plannedSavings < 0) throw new Error('Savings must be zero or more');
    res.json(updateFinanceProfile({ monthlyIncome, plannedSavings }));
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

// POST /api/goals
app.post('/api/goals', (req, res) => {
  try {
    const name = String(req.body.name ?? '').trim();
    const targetAmount = Number(req.body.targetAmount ?? req.body.target);
    const currentAmount = Number(req.body.currentAmount ?? req.body.saved ?? 0);
    const deadline = req.body.deadline ? String(req.body.deadline) : undefined;
    if (!name) throw new Error('Goal name is required');
    if (!Number.isFinite(targetAmount) || targetAmount <= 0) throw new Error('Goal target must be more than zero');
    if (!Number.isFinite(currentAmount) || currentAmount < 0) throw new Error('Saved amount must be zero or more');
    res.json(addSavingsGoal(name, targetAmount, currentAmount, deadline));
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

// PUT /api/goals/:id
app.put('/api/goals/:id', (req, res) => {
  try {
    const name = req.body.name === undefined ? undefined : String(req.body.name).trim();
    const targetAmount = req.body.targetAmount === undefined && req.body.target === undefined
      ? undefined
      : Number(req.body.targetAmount ?? req.body.target);
    const currentAmount = req.body.currentAmount === undefined && req.body.saved === undefined
      ? undefined
      : Number(req.body.currentAmount ?? req.body.saved);
    const deadline = req.body.deadline === undefined ? undefined : String(req.body.deadline);
    if (name !== undefined && !name) throw new Error('Goal name is required');
    if (targetAmount !== undefined && (!Number.isFinite(targetAmount) || targetAmount <= 0)) throw new Error('Goal target must be more than zero');
    if (currentAmount !== undefined && (!Number.isFinite(currentAmount) || currentAmount < 0)) throw new Error('Saved amount must be zero or more');
    res.json(updateSavingsGoal(req.params.id, { name, targetAmount, currentAmount, deadline }));
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

// DELETE /api/goals/:id
app.delete('/api/goals/:id', (req, res) => {
  try {
    res.json(removeSavingsGoal(req.params.id));
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

// DELETE /api/expenses/:id
app.delete('/api/expenses/:id', (req, res) => {
  try {
    removeItem(req.params.id);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// DELETE /api/expenses
app.delete('/api/expenses', (_req, res) => {
  try {
    clearAll();
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

const PORT = process.env.PORT ?? 3000;
app.listen(PORT, () => {
  console.log(`Server running at http://localhost:${PORT}`);
});
