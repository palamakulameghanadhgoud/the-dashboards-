import { can, type Actor, type Permission } from '../../auth/rbac.js';
import { ForbiddenError, NotLinkedError } from '../../utils/errors.js';
import type { BotContext } from './context.js';

export function requireActor(ctx: BotContext): Actor {
  if (!ctx.actor) throw new NotLinkedError();
  return ctx.actor;
}

export function requirePermission(ctx: BotContext, permission: Permission): Actor {
  const actor = requireActor(ctx);
  if (!can(actor, permission)) throw new ForbiddenError(`${actor.empId} lacks ${permission}`);
  return actor;
}
