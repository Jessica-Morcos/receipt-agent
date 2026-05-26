export type Category =
  | 'Food & Drink'
  | 'Groceries'
  | 'Transport'
  | 'Shopping'
  | 'Entertainment'
  | 'Health'
  | 'Bills & Utilities'
  | 'Other';

export interface ExpenseItem {
  id: string;
  name: string;
  quantity: number;
  price: number;
  total: number;
  category: Category;
  source: 'receipt' | 'barcode' | 'manual';
  merchant?: string;
  date: string;
  barcode?: string;
}

export interface ReceiptItem {
  name: string;
  quantity: number;
  price: number;
}

export interface Receipt {
  merchant: string;
  date: string;
  items: ReceiptItem[];
  subtotal: number;
  tax: number;
  total: number;
}

export interface ExpenseStore {
  items: ExpenseItem[];
  lastUpdated: string;
}

export interface PriceBookEntry {
  barcode: string;
  name: string;
  price: number;
  category: Category;
  updatedAt: string;
}

export interface PriceBook {
  items: PriceBookEntry[];
  lastUpdated: string;
}

export interface CategorySummary {
  category: Category;
  total: number;
  count: number;
}

export type BudgetMap = Partial<Record<Category, number>>;

export interface BudgetStore {
  budgets: BudgetMap;
  lastUpdated: string;
}

export interface SavingsGoal {
  id: string;
  name: string;
  targetAmount: number;
  currentAmount: number;
  deadline?: string;
  createdAt: string;
  updatedAt: string;
}

export interface FinanceProfile {
  monthlyIncome: number;
  plannedSavings: number;
  goals: SavingsGoal[];
  lastUpdated: string;
}
