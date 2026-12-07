import type { Employee } from '@prisma/client';
import express, { type NextFunction, type Request, type RequestHandler, type Response, Router } from 'express';
import { z, ZodError } from 'zod';
import { assertCan, Permission } from '../auth/rbac.js';
import { formatIst } from '../utils/dates.js';
import { callDto, contactPersonDto, extensionDto, meDto, intakeDto, personDto, staffDto, updateDto } from '../dashboard/mappers.js';
import type { ExtensionService } from '../modules/tasks/extensions.js';
import type { MeetingService } from '../modules/meetings/service.js';
import { minutesDocSchema } from '../modules/meetings/types.js';
import type { StaffService } from '../modules/employees/staff.js';
import type { DashboardAuth } from '../modules/auth/dashboard-auth.js';
import type { IntakeService } from '../modules/intake/service.js';
import type { ReviewService } from '../modules/intake/review.js';
import type { InsightsService } from '../modules/insights/service.js';
import type { TaskService } from '../modules/tasks/service.js';
import type { UpdatesService } from '../modules/updates/service.js';
import { AppError, ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../utils/errors.js';
import type { Logger } from '../utils/logger.js';
import type { EmployeeService } from '../modules/employees/service.js';
import type { ContactsService } from '../modules/contacts/service.js';
import type { CallService } from '../modules/calls/service.js';
import type { AgentService } from '../modules/agent/service.js';
import type { StaffImport } from '../modules/employees/staff-import.js';
import type { GoogleAuth } from '../modules/auth/google.js';
import { buildStaffWorkbook } from '../modules/employees/excel.js';

export const SESSION_COOKIE = 'ca_session';
const AUDIO_UPLOAD_RE = /^\/(meetings\/\d+\/audio|calls\/clips\/message)$/;
const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const XLSX_UPLOAD_RE = /^\/staff\/import$/;
const OAUTH_COOKIE = 'ca_oauth';
const MAX_AUDIO_UPLOAD = '25mb';

export interface ApiDeps {
  auth: DashboardAuth;
  insights: InsightsService;
  review: ReviewService;
  intake: IntakeService;
  tasks: TaskService;
  updates: UpdatesService;
  staff: StaffService;
  extensions: ExtensionService;
  meetings: MeetingService;
  employees: EmployeeService;
  contacts: ContactsService;
  calls: CallService;
  agent: AgentService;
  staffImport: StaffImport;
  googleAuth: GoogleAuth | null;
  allowedDomains: string[];
  logger: Logger;
  secureCookies: boolean;
}

type Handler = (req: Request, res: Response, actor: Employee) => Promise<unknown>;

const priority = z.enum(['low', 'medium', 'high', 'critical']);
const dueAt = z
  .string()
  .datetime({ offset: true })
  .nullable()
  .transform((v) => (v === null ? null : new Date(v)));
const id = z.coerce.number().int().positive().max(2_147_483_647);
const note = z.string().max(500).nullable().optional();

const editSchema = z
  .object({
    title: z.string().max(300).optional(),
    description: z.string().max(4000).nullable().optional(),
    priority: priority.optional(),
    dueAt: dueAt.optional(),
  })
  .strict();

const taskListQuery = z.object({
  status: z.enum(['open', 'overdue', 'blocked', 'done', 'cancelled', 'all']).default('open'),
  priority: priority.optional(),
  department: z.string().max(100).optional(),
  assignee: z.string().max(32).optional(),
  q: z.string().max(200).optional(),
});

function readCookie(req: Request, name: string): string | undefined {
  const header = req.headers.cookie;
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return undefined;
}

function csvCell(value: unknown): string {
  let s = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function createApiRouter(deps: ApiDeps): Router {
  const { auth, insights, review, intake, tasks, updates, staff, extensions, meetings, logger } = deps;
  const { employees, contacts, calls, agent, staffImport, googleAuth } = deps;
  const router = Router();

  router.use(express.json({ limit: '256kb' }));

  router.use((req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    if (req.method === 'GET' || req.method === 'HEAD') return next();
    const type = req.headers['content-type'] ?? '';
    const site = req.headers['sec-fetch-site'];
    const okType =
      type.startsWith('application/json') ||
      (type.startsWith('audio/') && AUDIO_UPLOAD_RE.test(req.path)) ||
      ((type.startsWith(XLSX_TYPE) || type.startsWith('application/octet-stream')) && XLSX_UPLOAD_RE.test(req.path));
    if (!okType || (site && site !== 'same-origin' && site !== 'none')) {
      res.status(403).json({ error: 'forbidden', message: 'Cross-site or non-JSON request rejected.' });
      return;
    }
    next();
  });

  function cookieOptions(maxAgeSeconds: number) {
    return {
      httpOnly: true,
      sameSite: 'strict' as const,
      secure: deps.secureCookies,
      path: '/',
      maxAge: maxAgeSeconds * 1000,
    };
  }

  const authed =
    (fn: Handler): RequestHandler =>
    async (req, res, next) => {
      try {
        const actor = await auth.resolve(readCookie(req, SESSION_COOKIE));
        if (!actor) {
          res.status(401).json({ error: 'unauthenticated', message: 'Please sign in again from Telegram.' });
          return;
        }
        const result = await fn(req, res, actor);
        if (!res.headersSent) res.json(result ?? { ok: true });
      } catch (err) {
        next(err);
      }
    };

  router.get('/auth/options', (_req, res) => {
    res.json({ google: !!googleAuth, allowedDomains: deps.allowedDomains, botLink: staff.botLink() });
  });

  router.get('/auth/google/start', async (_req, res, next) => {
    try {
      if (!googleAuth) {
        res.redirect('/login?error=google_off');
        return;
      }
      const { url, state } = await googleAuth.start();
      res.cookie(OAUTH_COOKIE, state, { httpOnly: true, sameSite: 'lax', secure: deps.secureCookies, path: '/api/auth/google', maxAge: 10 * 60 * 1000 });
      res.redirect(url);
    } catch (err) {
      next(err);
    }
  });

  router.get('/auth/google/callback', async (req, res, next) => {
    try {
      res.clearCookie(OAUTH_COOKIE, { path: '/api/auth/google' });
      const q = z.object({ code: z.string().max(2000).optional(), state: z.string().max(200).optional(), error: z.string().max(200).optional() }).parse(req.query);
      if (!googleAuth || q.error || !q.code || !q.state) {
        res.redirect(`/login?error=${q.error === 'access_denied' ? 'cancelled' : 'google_failed'}`);
        return;
      }
      const result = await googleAuth.finish(q.code, q.state, readCookie(req, OAUTH_COOKIE));
      if (!result.ok) {
        res.redirect(`/login?error=${result.reason === 'domain' ? 'domain' : result.reason === 'state' ? 'expired' : 'google_failed'}`);
        return;
      }
      const emp = await employees.getActiveByEmail(result.email);
      if (!emp) {
        logger.info({ domain: result.email.split('@')[1] }, 'google sign-in: email not on staff list');
        res.redirect('/login?error=not_registered');
        return;
      }
      const session = await auth.signInVerified(emp.empId, 'google');
      if (!session) {
        res.redirect('/login?error=staff_only');
        return;
      }
      res.cookie(SESSION_COOKIE, session.sessionId, cookieOptions(auth.sessionTtlSeconds));
      res.redirect('/');
    } catch (err) {
      next(err);
    }
  });

  router.post('/auth/exchange', async (req, res, next) => {
    try {
      const { token } = z.object({ token: z.string().max(100) }).parse(req.body);
      const result = await auth.exchange(token);
      if (!result) {
        res.status(401).json({
          error: 'invalid_link',
          message: 'This sign-in link has expired or was already used. Send /dashboard to the bot for a new one.',
        });
        return;
      }
      res.cookie(SESSION_COOKIE, result.sessionId, cookieOptions(auth.sessionTtlSeconds));
      res.json(meDto(result.employee));
    } catch (err) {
      next(err);
    }
  });

  router.post('/auth/logout', async (req, res, next) => {
    try {
      await auth.logout(readCookie(req, SESSION_COOKIE));
      res.clearCookie(SESSION_COOKIE, { path: '/' });
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  router.get('/me', authed(async (_req, _res, actor) => meDto(actor)));

  router.get('/overview', authed((_req, _res, actor) => insights.overview(actor)));

  router.get(
    '/calendar',
    authed((req, _res, actor) =>
      insights.calendar(actor, z.object({ month: z.string().max(7) }).parse(req.query).month),
    ),
  );

  router.get(
    '/tasks',
    authed((req, _res, actor) => {
      const q = taskListQuery.parse(req.query);
      return insights.listTasks(actor, {
        status: q.status,
        priority: q.priority,
        department: q.department || undefined,
        assigneeEmpId: q.assignee || undefined,
        search: q.q || undefined,
      });
    }),
  );

  router.post(
    '/tasks',
    authed(async (req, _res, actor) => {
      const body = z
        .object({
          title: z.string().min(1).max(300),
          description: z.string().max(4000).nullable().default(null),
          assigneeEmpId: z.string().min(1).max(32).optional(),
          assigneeEmpIds: z.array(z.string().min(1).max(32)).max(50).optional(),
          priority: priority.default('medium'),
          dueAt: dueAt.default(null),
          requestId: z.string().uuid(),
        })
        .parse(req.body);
      const ids = [...new Set([...(body.assigneeEmpIds ?? []), ...(body.assigneeEmpId ? [body.assigneeEmpId] : [])])];
      if (ids.length === 0) throw new ValidationError('no assignee', 'Choose at least one person.');
      const people = await Promise.all(ids.map((e) => insights.person(actor, e)));
      const results = [];
      for (const empId of ids) {
        const sharedWith = people.filter((p) => p && p.empId !== empId).map((p) => p!.name);
        const r = await tasks.createDirect(
          actor,
          { ...body, assigneeEmpId: empId, requestId: ids.length > 1 ? `${body.requestId}:${empId}` : body.requestId, sharedWith },
          'dashboard',
        );
        results.push({
          taskId: r.kind === 'created' ? r.task.id : r.taskId,
          empId,
          delivered: r.kind === 'created' ? r.delivery.delivered : true,
        });
      }
      return {
        ...(await insights.taskDetail(actor, results[0]!.taskId)),
        delivered: results.every((r) => r.delivered),
        created: results,
      };
    }),
  );

  router.get('/tasks/:id', authed((req, _res, actor) => insights.taskDetail(actor, id.parse(req.params.id))));

  router.patch(
    '/tasks/:id',
    authed(async (req, _res, actor) => {
      const taskId = id.parse(req.params.id);
      await tasks.updateDetails(actor, taskId, editSchema.parse(req.body));
      return insights.taskDetail(actor, taskId);
    }),
  );

  router.post(
    '/tasks/:id/reassign',
    authed(async (req, _res, actor) => {
      const taskId = id.parse(req.params.id);
      const body = z.object({ assigneeEmpId: z.string().min(1).max(32), note }).parse(req.body);
      await tasks.reassign(actor, taskId, body.assigneeEmpId, body.note ?? null);
      return insights.taskDetail(actor, taskId);
    }),
  );

  router.post(
    '/tasks/:id/cancel',
    authed(async (req, _res, actor) => {
      const taskId = id.parse(req.params.id);
      const body = z.object({ reason: note }).parse(req.body);
      await tasks.cancel(actor, taskId, body.reason ?? null);
      return insights.taskDetail(actor, taskId);
    }),
  );

  router.post(
    '/tasks/:id/nudge',
    authed(async (req, _res, actor) => {
      const body = z.object({ note }).parse(req.body);
      return tasks.nudge(actor, id.parse(req.params.id), body.note ?? null);
    }),
  );

  router.get(
    '/intake',
    authed(async (req, _res, actor) => {
      const { filter } = z
        .object({ filter: z.enum(['needs_review', 'all']).default('needs_review') })
        .parse(req.query);
      return (await review.list(actor, filter)).map(intakeDto);
    }),
  );

  router.post(
    '/intake',
    authed(async (req, _res, actor) => {
      const { text } = z.object({ text: z.string().max(12_000) }).parse(req.body);
      const created = await intake.submitFromDashboard(actor, text);
      return { id: created.id };
    }),
  );

  router.get(
    '/intake/:id',
    authed(async (req, _res, actor) => intakeDto(await review.get(actor, id.parse(req.params.id)))),
  );

  router.get(
    '/intake/:id/audio',
    authed(async (req, res, actor) => {
      const file = await intake.getAudio(actor, id.parse(req.params.id));
      res.setHeader('Content-Type', file.mimeType);
      res.setHeader('Content-Length', String(file.data.length));
      res.setHeader('Cache-Control', 'private, max-age=300');
      res.end(file.data);
    }),
  );

  router.post(
    '/intake/:id/retry',
    authed(async (req, _res, actor) => {
      const intakeId = id.parse(req.params.id);
      await intake.retry(actor, intakeId);
      return intakeDto(await review.get(actor, intakeId));
    }),
  );

  router.post(
    '/intake/:id/proposals',
    authed(async (req, _res, actor) => {
      const intakeId = id.parse(req.params.id);
      const body = editSchema
        .extend({ title: z.string().min(1).max(300), mentionedName: z.string().max(100).nullable().optional() })
        .parse(req.body);
      await review.addManualProposal(actor, intakeId, body);
      return intakeDto(await review.get(actor, intakeId));
    }),
  );

  router.patch(
    '/proposals/:id',
    authed(async (req, _res, actor) => {
      const p = await review.editProposal(actor, id.parse(req.params.id), editSchema.parse(req.body));
      return intakeDto(await review.get(actor, p.intakeId));
    }),
  );

  router.post(
    '/proposals/:id/assign',
    authed(async (req, _res, actor) => {
      const body = editSchema.extend({ assigneeEmpId: z.string().min(1).max(32) }).parse(req.body);
      const result = await review.assign(actor, id.parse(req.params.id), body);
      if (result.kind === 'already_reviewed') {
        throw new ConflictError('proposal already reviewed', 'This item was already reviewed. Refreshing.');
      }
      return {
        taskId: result.task.id,
        delivered: result.delivery.delivered,
        reason: result.delivery.delivered ? null : result.delivery.reason,
        intake: intakeDto(await review.get(actor, result.intakeId)),
      };
    }),
  );

  router.post(
    '/proposals/:id/reject',
    authed(async (req, _res, actor) => {
      const body = z.object({ reason: note }).parse(req.body);
      const p = await review.reject(actor, id.parse(req.params.id), body.reason ?? null);
      return intakeDto(await review.get(actor, p.intakeId));
    }),
  );

  router.get(
    '/people',
    authed((req, _res, actor) =>
      insights.directory(actor, z.object({ q: z.string().max(100).default('') }).parse(req.query).q),
    ),
  );

  const staffBody = z.object({
    name: z.string().max(120),
    department: z.string().max(100).nullable(),
    designation: z.string().max(100).nullable(),
    role: z.enum(['employee', 'pa']),
    phone: z.string().max(20),
    email: z.string().max(200).nullable().optional(),
    salutation: z.string().max(10).nullable().optional(),
  });

  router.get(
    '/staff',
    authed(async (req, _res, actor) => {
      const q = z.object({ q: z.string().max(100).default(''), inactive: z.enum(['0', '1']).default('0') }).parse(req.query);
      return (await staff.list(actor, q.q, q.inactive === '1')).map((e) => staffDto(e, actor));
    }),
  );

  router.post(
    '/staff',
    authed(async (req, _res, actor) => {
      const body = staffBody.extend({ empId: z.string().min(1).max(32) }).parse(req.body);
      return staffDto(await staff.create(actor, body), actor);
    }),
  );

  router.patch(
    '/staff/:empId',
    authed(async (req, _res, actor) => {
      const empId = z.string().min(1).max(32).parse(req.params.empId);
      const body = staffBody.partial().extend({ active: z.boolean().optional() }).strict().parse(req.body);
      return staffDto(await staff.update(actor, empId, body), actor);
    }),
  );

  router.post(
    '/staff/:empId/unlink-telegram',
    authed(async (req, _res, actor) => {
      const empId = z.string().min(1).max(32).parse(req.params.empId);
      return staffDto(await staff.resetTelegram(actor, empId), actor);
    }),
  );

  router.get(
    '/staff/export.xlsx',
    authed(async (_req, res, actor) => {
      const people = await staff.list(actor, '', true);
      const data = await buildStaffWorkbook(people);
      res.setHeader('Content-Type', XLSX_TYPE);
      res.setHeader('Content-Disposition', 'attachment; filename="staff-access.xlsx"');
      res.send(data);
    }),
  );

  router.post(
    '/staff/import',
    express.raw({ type: [XLSX_TYPE, 'application/octet-stream'], limit: '5mb' }),
    authed(async (req, _res, actor) => {
      if (!Buffer.isBuffer(req.body) || req.body.length === 0) throw new ValidationError('no file', 'Choose an Excel file.');
      const q = z.object({ apply: z.enum(['0', '1']).default('0'), invite: z.enum(['0', '1']).default('0') }).parse(req.query);
      return q.apply === '1' ? staffImport.apply(actor, req.body, q.invite === '1') : staffImport.preview(actor, req.body);
    }),
  );

  router.post(
    '/staff/invite',
    authed(async (req, _res, actor) => {
      const body = z.object({ empIds: z.array(z.string().min(1).max(32)).max(3000).nullable().default(null) }).parse(req.body);
      const r = await staff.sendInvites(actor, body.empIds);
      return { sent: r.sent.length, noEmail: r.noEmail, alreadyLinked: r.alreadyLinked.length, failed: r.failed.length };
    }),
  );

  const recipients = {
    empIds: z.array(z.string().min(1).max(32)).max(500).default([]),
    departments: z.array(z.string().min(1).max(100)).max(50).default([]),
    hodsOnly: z.boolean().default(false),
    allStaff: z.boolean().default(false),
  };

  router.get(
    '/contacts',
    authed(async (_req, _res, actor) => {
      const { people, hods } = await contacts.directory(actor);
      return {
        people: people.map(contactPersonDto),
        hods: hods.map(contactPersonDto),
        callsLive: calls.live,
        callProvider: calls.providerName,
        clips: await calls.clipStatus(),
      };
    }),
  );

  router.post(
    '/contacts/message',
    authed(async (req, _res, actor) => {
      const body = z.object({ ...recipients, text: z.string().max(1500) }).parse(req.body);
      const r = await contacts.message(actor, body, body.text);
      return { delivered: r.delivered.map(personDto), notLinked: r.notLinked.map(personDto), failed: r.failed.map(personDto) };
    }),
  );

  router.get(
    '/calls',
    authed(async (req, _res, actor) => {
      const { limit } = z.object({ limit: z.coerce.number().int().min(1).max(300).default(100) }).parse(req.query);
      return (await calls.recent(actor, limit)).map(callDto);
    }),
  );

  router.post(
    '/calls',
    authed(async (req, _res, actor) => {
      const body = z
        .object({ ...recipients, reason: z.string().max(200).nullable().default(null), taskId: id.nullable().default(null), alsoTelegram: z.boolean().default(true) })
        .parse(req.body);
      const r = await calls.place(actor, body);
      return { batchId: r.batchId, live: r.live, calls: r.calls.map(callDto), skipped: r.skipped };
    }),
  );

  router.post(
    '/calls/clips/:kind',
    express.raw({ type: 'audio/*', limit: '2mb' }),
    authed(async (req, _res, actor) => {
      const kind = z.enum(['message']).parse(req.params.kind);
      if (!Buffer.isBuffer(req.body)) throw new ValidationError('no audio', 'Upload or record the clip first.');
      await calls.saveClip(actor, kind, req.body, req.headers['content-type'] ?? '');
      return calls.clipStatus();
    }),
  );

  router.get(
    '/calls/clips/:kind',
    authed(async (req, res, actor) => {
      assertCan(actor, Permission.ContactStaff);
      const clip = await calls.readClip(z.enum(['message']).parse(req.params.kind));
      if (!clip) throw new NotFoundError('recording', String(req.params.kind));
      res.setHeader('Content-Type', clip.mime);
      res.send(clip.data);
    }),
  );

  router.post(
    '/agent/plan',
    authed((req, _res, actor) => agent.plan(actor, z.object({ text: z.string().max(2000) }).parse(req.body).text)),
  );

  router.post(
    '/agent/plans/:planId/run',
    authed(async (req, _res, actor) => {
      const planId = z.string().regex(/^[A-Za-z0-9_-]{8,32}$/).parse(req.params.planId);
      const body = z.object({ only: z.array(z.number().int().min(0).max(20)).nullable().default(null) }).parse(req.body);
      return { results: await agent.run(actor, planId, body.only) };
    }),
  );

  router.post(
    '/agent/plans/:planId/discard',
    authed(async (req, _res, actor) => {
      await agent.discard(actor, z.string().regex(/^[A-Za-z0-9_-]{8,32}$/).parse(req.params.planId));
      return { ok: true };
    }),
  );

  router.get(
    '/extensions',
    authed(async (req, _res, actor) => {
      const { status } = z.object({ status: z.enum(['pending', 'all']).default('pending') }).parse(req.query);
      const now = new Date();
      return (await extensions.list(actor, status)).map((r) => extensionDto(r, now));
    }),
  );

  router.post(
    '/extensions/:id/decide',
    authed(async (req, _res, actor) => {
      const body = z.object({ approve: z.boolean(), note }).parse(req.body);
      const result = await extensions.decide(actor, id.parse(req.params.id), body.approve, body.note ?? null, 'dashboard');
      if (result.kind === 'already_decided') {
        throw new ConflictError('already decided', `This request was already ${result.request.status}.`);
      }
      return extensionDto(result.request, new Date());
    }),
  );

  const scheduleBody = z.object({
    title: z.string().min(1).max(200),
    seriesName: z.string().max(120).nullable().default(null),
    scheduledAt: z.string().datetime({ offset: true }).transform((v) => new Date(v)),
    agenda: z.string().max(5000).nullable().default(null),
    attendeeEmpIds: z.array(z.string().min(1).max(32)).max(100).default([]),
    notify: z.boolean().default(true),
  });

  router.get(
    '/meetings',
    authed((req, _res, actor) =>
      meetings.list(actor, z.object({ tab: z.enum(['upcoming', 'minutes', 'history']).default('upcoming') }).parse(req.query).tab),
    ),
  );

  router.post(
    '/meetings',
    authed(async (req, _res, actor) => {
      const m = await meetings.schedule(actor, scheduleBody.parse(req.body), 'dashboard');
      return meetings.detail(actor, m.id);
    }),
  );

  router.get('/meetings/:id', authed((req, _res, actor) => meetings.detail(actor, id.parse(req.params.id))));

  router.patch(
    '/meetings/:id',
    authed(async (req, _res, actor) => {
      const meetingId = id.parse(req.params.id);
      const body = scheduleBody
        .pick({ title: true, scheduledAt: true, agenda: true, attendeeEmpIds: true })
        .extend({ notes: z.string().max(60_000).nullable() })
        .partial()
        .strict()
        .parse(req.body);
      await meetings.update(actor, meetingId, body);
      return meetings.detail(actor, meetingId);
    }),
  );

  router.post(
    '/meetings/:id/audio',
    express.raw({ type: 'audio/*', limit: MAX_AUDIO_UPLOAD }),
    authed(async (req, _res, actor) => {
      const meetingId = id.parse(req.params.id);
      if (!Buffer.isBuffer(req.body)) throw new ValidationError('no audio', 'Upload an audio file.');
      await meetings.uploadAudio(actor, meetingId, req.body, req.headers['content-type'] ?? 'audio/ogg');
      return meetings.detail(actor, meetingId);
    }),
  );

  router.post(
    '/meetings/:id/process',
    authed(async (req, _res, actor) => {
      const meetingId = id.parse(req.params.id);
      await meetings.startProcessing(actor, meetingId, 'dashboard');
      return meetings.detail(actor, meetingId);
    }),
  );

  router.put(
    '/meetings/:id/minutes',
    authed(async (req, _res, actor) => {
      const meetingId = id.parse(req.params.id);
      await meetings.saveMinutes(actor, meetingId, minutesDocSchema.parse(req.body));
      return meetings.detail(actor, meetingId);
    }),
  );

  router.post(
    '/meetings/:id/request-approval',
    authed(async (req, _res, actor) => {
      const meetingId = id.parse(req.params.id);
      await meetings.requestApproval(actor, meetingId);
      return meetings.detail(actor, meetingId);
    }),
  );

  router.post(
    '/meetings/:id/approve',
    authed(async (req, _res, actor) => {
      const meetingId = id.parse(req.params.id);
      const result = await meetings.approve(actor, meetingId);
      return { ...(await meetings.detail(actor, meetingId)), result };
    }),
  );

  router.post(
    '/meetings/:id/next',
    authed(async (req, _res, actor) => {
      const body = z.object({ scheduledAt: scheduleBody.shape.scheduledAt }).parse(req.body);
      const m = await meetings.scheduleNext(actor, id.parse(req.params.id), body.scheduledAt);
      return meetings.detail(actor, m.id);
    }),
  );

  router.get('/departments', authed((_req, _res, actor) => insights.departments(actor)));

  router.get('/updates', authed(async (_req, _res, actor) => (await updates.recent(actor, 100)).map(updateDto)));

  router.post(
    '/updates',
    authed(async (req, _res, actor) => {
      const body = z
        .object({ body: z.string().max(2000), important: z.boolean().default(false), taskId: id.nullable().default(null) })
        .parse(req.body);
      return updateDto(await updates.post(actor, body));
    }),
  );

  router.get('/reports', authed((_req, _res, actor) => insights.report(actor)));

  router.get(
    '/reports/tasks.csv',
    authed(async (_req, res, actor) => {
      const rows = await insights.exportTasks(actor);
      const header = ['id', 'title', 'status', 'priority', 'due', 'overdue', 'assignee_id', 'assignee', 'department', 'assigned_via', 'created', 'completed'];
      const lines = rows.map((t) =>
        [
          t.id,
          t.title,
          t.status,
          t.priority,
          t.dueAt ? formatIst(new Date(t.dueAt)) : '',
          t.overdue ? 'yes' : 'no',
          t.assignee.empId,
          t.assignee.name,
          t.assignee.department ?? '',
          t.assignedVia,
          formatIst(new Date(t.createdAt)),
          t.completedAt ? formatIst(new Date(t.completedAt)) : '',
        ]
          .map(csvCell)
          .join(','),
      );
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="tasks.csv"');
      res.send([header.join(','), ...lines].join('\r\n'));
    }),
  );

  router.use((_req, res) => {
    res.status(404).json({ error: 'not_found', message: 'Unknown API route.' });
  });

  router.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof ZodError) {
      res.status(400).json({ error: 'invalid_request', message: err.issues[0]?.message ?? 'Invalid request.' });
      return;
    }
    if (err instanceof SyntaxError) {
      res.status(400).json({ error: 'invalid_json', message: 'Malformed JSON body.' });
      return;
    }
    if (err instanceof AppError) {
      const status =
        err instanceof ForbiddenError
          ? 403
          : err instanceof NotFoundError
            ? 404
            : err instanceof ConflictError
              ? 409
              : err instanceof ValidationError
                ? 400
                : 400;
      if (status === 403) logger.warn({ msg: err.message }, 'forbidden api call');
      res.status(status).json({ error: err.name, message: err.userMessage });
      return;
    }
    logger.error({ err }, 'api error');
    res.status(500).json({ error: 'internal_error', message: 'Something went wrong. Please try again.' });
  });

  return router;
}
