import type { Employee } from '@prisma/client';
import type { Context } from 'grammy';

export interface BotContext extends Context {
  actor: Employee | null;
}
