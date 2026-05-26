import * as fs from 'fs';
import * as path from 'path';
import { BudgetMap, BudgetStore, ExpenseItem, ExpenseStore, PriceBook, PriceBookEntry } from './types';

const STORE_PATH = path.resolve('./expenses.json');
const PRICE_BOOK_PATH = path.resolve('./prices.json');

function emptyStore(): ExpenseStore {
  return { items: [], lastUpdated: new Date().toISOString() };
}

function emptyPriceBook(): PriceBook {
  return { items: [], lastUpdated: new Date().toISOString() };
}

export function loadExpenses(): ExpenseStore {
  try {
    const raw = fs.readFileSync(STORE_PATH, 'utf-8');
    return JSON.parse(raw) as ExpenseStore;
  } catch {
    return emptyStore();
  }
}

export function loadPriceBook(): PriceBook {
  try {
    const raw = fs.readFileSync(PRICE_BOOK_PATH, 'utf-8');
    return JSON.parse(raw) as PriceBook;
  } catch {
    return emptyPriceBook();
  }
}

export function saveExpenses(store: ExpenseStore): void {
  store.lastUpdated = new Date().toISOString();
  fs.writeFileSync(STORE_PATH, JSON.stringify(store, null, 2));
}

export function savePriceBook(priceBook: PriceBook): void {
  priceBook.lastUpdated = new Date().toISOString();
  fs.writeFileSync(PRICE_BOOK_PATH, JSON.stringify(priceBook, null, 2));
}

export function addItems(items: ExpenseItem[]): void {
  const store = loadExpenses();
  store.items.push(...items);
  saveExpenses(store);
}

export function upsertPriceBookEntry(item: ExpenseItem): void {
  if (!item.barcode || item.price <= 0) return;

  const priceBook = loadPriceBook();
  const aliases = new Set([item.barcode]);
  if (item.barcode.length === 13 && item.barcode.startsWith('0')) aliases.add(item.barcode.slice(1));
  if (item.barcode.length === 12) aliases.add(`0${item.barcode}`);

  for (const barcode of aliases) {
    const entry: PriceBookEntry = {
      barcode,
      name: item.name,
      price: item.price,
      category: item.category,
      updatedAt: new Date().toISOString(),
    };
    const existingIndex = priceBook.items.findIndex((stored) => stored.barcode === barcode);
    if (existingIndex >= 0) {
      priceBook.items[existingIndex] = entry;
    } else {
      priceBook.items.push(entry);
    }
  }
  savePriceBook(priceBook);
}

export function removeItem(id: string): void {
  const store = loadExpenses();
  store.items = store.items.filter((item) => item.id !== id);
  saveExpenses(store);
}

export function clearAll(): void {
  saveExpenses(emptyStore());
}

const BUDGET_PATH = path.resolve('./budgets.json');

export function loadBudgets(): BudgetStore {
  try {
    const raw = fs.readFileSync(BUDGET_PATH, 'utf-8');
    return JSON.parse(raw) as BudgetStore;
  } catch {
    return { budgets: {}, lastUpdated: new Date().toISOString() };
  }
}

export function saveBudgets(store: BudgetStore): void {
  store.lastUpdated = new Date().toISOString();
  fs.writeFileSync(BUDGET_PATH, JSON.stringify(store, null, 2));
}

export function setBudget(category: keyof BudgetMap, amount: number | null): void {
  const store = loadBudgets();
  if (amount === null) {
    delete store.budgets[category];
  } else {
    store.budgets[category] = amount;
  }
  saveBudgets(store);
}
