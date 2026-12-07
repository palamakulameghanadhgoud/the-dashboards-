import type { Container } from '../../container.js';

export type BotDeps = Pick<
  Container,
  'employees' | 'tasks' | 'intent' | 'logger' | 'intake' | 'dashboardAuth' | 'dashboardUrl' | 'extensions' | 'meetings' | 'agent'
>;
