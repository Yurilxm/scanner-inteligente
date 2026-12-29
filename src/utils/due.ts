// Situação do vencimento de uma conta não paga: a mesma regra e os mesmos textos em todas as telas
import { daysUntil, todayISO } from './format';

export type DueStatus = 'overdue' | 'today' | null;
type Bill = { dueDate: string | null; isPaid?: number };

export function dueStatus(bill: Bill, now: Date = new Date()): DueStatus {
  if (!bill.dueDate || bill.isPaid === 1) return null;
  const today = todayISO(now);
  if (bill.dueDate < today) return 'overdue';
  return bill.dueDate === today ? 'today' : null;
}

// "Vencida há 3 dias", "Vencida ontem", "Vence hoje"; null quando não há o que destacar
export function dueLabel(bill: Bill, now: Date = new Date()): string | null {
  const status = dueStatus(bill, now);
  if (status === 'today') return 'Vence hoje';
  if (status !== 'overdue') return null;
  const late = -daysUntil(new Date(`${bill.dueDate}T00:00:00`), now);
  return late === 1 ? 'Vencida ontem' : `Vencida há ${late} dias`;
}

// "2 contas vencidas · 1 vence hoje"; null se estiver tudo em dia
export function dueSummary({ overdue, dueToday }: { overdue: number; dueToday: number }): string | null {
  const parts = [];
  if (overdue > 0) parts.push(overdue === 1 ? '1 conta vencida' : `${overdue} contas vencidas`);
  if (dueToday > 0) parts.push(dueToday === 1 ? '1 vence hoje' : `${dueToday} vencem hoje`);
  return parts.length > 0 ? parts.join(' · ') : null;
}
