/* eslint-disable @typescript-eslint/no-explicit-any */
import { execSync } from 'node:child_process';
import { Bot } from 'grammy';
import type { BotConfig } from 'grammy';
import type { Update } from 'grammy/types';
import { createIntentParser } from '../src/ai/intent.js';
import { configureBot } from '../src/channels/telegram/bot.js';
import type { BotContext } from '../src/channels/telegram/context.js';
import { createTelegramSender } from '../src/channels/telegram/sender.js';
import { loadEnv } from '../src/config/env.js';
import { createContainer } from '../src/container.js';
import { createLogger } from '../src/utils/logger.js';

if (process.env.NODE_ENV === 'production' || process.env.SMOKE_ALLOW_DB_WRITES !== '1') {
  process.stderr.write('Refusing to run: set SMOKE_ALLOW_DB_WRITES=1 (uses a separate *_smoke database).\n');
  process.exit(2);
}
const startedAt = new Date(0);

const smokeDbUrl = new URL(process.env.DATABASE_URL ?? '');
smokeDbUrl.pathname = `${smokeDbUrl.pathname.replace(/_smoke$/, '')}_smoke`;
process.env.DATABASE_URL = smokeDbUrl.toString();
const smokeRedisUrl = new URL(process.env.REDIS_URL ?? 'redis://localhost:6379');
smokeRedisUrl.pathname = '/15';
process.env.REDIS_URL = smokeRedisUrl.toString();
process.env.TELEGRAM_BOT_TOKEN = `123456:${'A'.repeat(35)}`;
execSync('npx prisma migrate deploy', { stdio: 'ignore', env: process.env });
const env = loadEnv();
const logger = createLogger('error', false);

const botInfo = {
  id: 1,
  is_bot: true,
  first_name: 'Campus',
  username: 'campus_bot',
  can_join_groups: false,
  can_read_all_group_messages: false,
  supports_inline_queries: false,
  can_connect_to_business: false,
  has_main_web_app: false,
} as unknown as NonNullable<BotConfig<BotContext>['botInfo']>;
const bot = new Bot<BotContext>(env.TELEGRAM_BOT_TOKEN, { botInfo });

type Out = { method: string; payload: Record<string, any> };
const outbox: Out[] = [];
bot.api.config.use(async (_prev, method, payload) => {
  outbox.push({ method, payload: payload as Record<string, any> });
  const result =
    method === 'sendMessage'
      ? {
          message_id: outbox.length,
          date: 0,
          chat: { id: (payload as any).chat_id, type: 'private' },
          text: '',
        }
      : true;
  return { ok: true, result } as any;
});

const container = createContainer({
  env,
  logger,
  sender: createTelegramSender(bot.api),
  audio: { download: async () => ({ data: Buffer.from('fake'), filename: 'voice.ogg', mimeType: 'audio/ogg' }) },
});
const intent = createIntentParser({
  logger,
  defaultDueHour: 17,
  llm: {
    async completeJson({ user }) {
      if (user.includes('2041'))
        return {
          intent: 'assign_task',
          assignee: { emp_id: '2041', name: null },
          title: 'Prepare the NAAC report',
          due_phrase: 'Friday',
          due_date: null,
          priority: 'high',
        };
      if (user.includes('Ravikumar'))
        return {
          intent: 'assign_task',
          assignee: { emp_id: null, name: 'Dr Ravikumar' },
          title: 'Review the lab budget',
          due_phrase: 'next Monday',
          due_date: null,
        };
      if (user.includes('Ravi'))
        return {
          intent: 'assign_task',
          assignee: { emp_id: null, name: 'Ravi' },
          title: 'Update the timetable',
          due_phrase: 'tomorrow',
          due_date: null,
        };
      return { intent: 'unknown', assignee: { emp_id: null, name: null }, title: null };
    },
  },
});
configureBot(bot, { ...container, intent });

let updateId = 1;
const user = (id: number) => ({ id, is_bot: false, first_name: `U${id}` });
const chat = (id: number) => ({ id, type: 'private' as const, first_name: `U${id}` });

async function send(chatId: number, text: string) {
  const cmd = /^\/\w+/.exec(text);
  const update = {
    update_id: updateId++,
    message: {
      message_id: updateId,
      date: 0,
      chat: chat(chatId),
      from: user(chatId),
      text,
      ...(cmd ? { entities: [{ type: 'bot_command', offset: 0, length: cmd[0].length }] } : {}),
    },
  } as Update;
  const start = outbox.length;
  await bot.handleUpdate(update);
  return outbox.slice(start);
}

async function contact(chatId: number, phone: string, ownerId = chatId) {
  const start = outbox.length;
  await bot.handleUpdate({
    update_id: updateId++,
    message: {
      message_id: updateId,
      date: 0,
      chat: chat(chatId),
      from: user(chatId),
      contact: { phone_number: phone, first_name: 'x', user_id: ownerId },
    },
  } as Update);
  return outbox.slice(start);
}

async function click(chatId: number, data: string, markup?: unknown) {
  const start = outbox.length;
  await bot.handleUpdate({
    update_id: updateId++,
    callback_query: {
      id: String(updateId),
      from: user(chatId),
      chat_instance: 'x',
      data,
      message: { message_id: 1, date: 0, chat: chat(chatId), text: 'x', reply_markup: markup },
    },
  } as Update);
  return outbox.slice(start);
}

const texts = (outs: Out[]) =>
  outs.map(
    (o) => `${o.method}→${o.payload.chat_id ?? ''}: ${String(o.payload.text ?? '').replace(/\n/g, ' | ')}`,
  );
const buttons = (o: Out | undefined): string[] =>
  (o?.payload.reply_markup?.inline_keyboard ?? []).flat().map((b: any) => b.callback_data);
let failures = 0;
function check(label: string, cond: boolean, detail?: unknown) {
  if (!cond) failures++;
  process.stdout.write(
    `${cond ? 'PASS' : 'FAIL'}  ${label}${!cond && detail ? `\n      ${JSON.stringify(detail)}` : ''}\n`,
  );
}

async function link(chatId: number, empId: string, phone: string) {
  await send(chatId, '/start');
  await send(chatId, empId);
  return contact(chatId, phone);
}

const FIXTURES = [
  ['1001', 'Dr. A. Ramakrishna', 'principal', '9000000001'],
  ['1002', 'Sunita Lakshmi', 'pa', '9000000002'],
  ['2041', 'Ravi Kumar', 'employee', '9000000041'],
  ['2042', 'Priya Sharma', 'employee', '9000000042'],
  ['2044', 'Ravi Teja', 'employee', '9000000044'],
  ['2045', 'Meena Iyer', 'employee', '9000000045'],
] as const;

async function resetFixtures() {
  await container.prisma.$executeRawUnsafe(
    'TRUNCATE task_updates, extension_requests, tasks, followup_updates, followups, meeting_attendees, meetings, meeting_series, notifications_log, audit_log, notification_prefs, employees RESTART IDENTITY CASCADE',
  );
  await container.prisma.employee.createMany({
    data: FIXTURES.map(([empId, name, role, phone]) => ({ empId, name, role, phone, department: 'Dept' })),
  });
  await container.redis.flushdb();
}

async function main() {
  await resetFixtures();
  const P = 9001,
    PA = 9002,
    RAVI = 9041,
    TEJA = 9044,
    MEENA = 9045;

  check(
    'principal links',
    texts(await link(P, '1001', '+91 90000 00001'))
      .join()
      .includes('Linked'),
  );
  check(
    'pa links',
    texts(await link(PA, '1002', '9000000002'))
      .join()
      .includes('Linked'),
  );
  check(
    '2041 links',
    texts(await link(RAVI, '2041', '9000000041'))
      .join()
      .includes('Linked'),
  );
  check(
    '2044 links',
    texts(await link(TEJA, '2044', '9000000044'))
      .join()
      .includes('Linked'),
  );
  check(
    'wrong phone rejected',
    texts(await link(MEENA, '2045', '9111111111'))
      .join()
      .includes("couldn't verify"),
  );
  check(
    'foreign contact rejected',
    texts(
      await (async () => {
        await send(MEENA, '2045');
        return contact(MEENA, '9000000045', 4242);
      })(),
    )
      .join()
      .includes('your own number'),
  );

  const unlinked = texts(await send(7777, '/mytasks')).join();
  check('unlinked user blocked from /mytasks', unlinked.includes('not linked'), unlinked);

  const empAssign = texts(await send(RAVI, '/assign Give 2042 something')).join();
  check('employee cannot /assign', empAssign.includes('permission'), empAssign);

  const card = await send(P, '/assign Give 2041 the NAAC report due Friday');
  const cardMsg = card.find((o) => o.method === 'sendMessage');
  const okData = buttons(cardMsg).find((d) => d.startsWith('as:ok:'));
  check(
    'principal gets confirm card',
    !!okData && String(cardMsg?.payload.text).includes('Ravi Kumar'),
    texts(card),
  );

  const confirmed = await click(P, okData!);
  const dm = confirmed.find((o) => o.method === 'sendMessage' && o.payload.chat_id === RAVI);
  const taskBtns = buttons(dm);
  check(
    'assignee DM with Ack/Help/Done',
    taskBtns.length === 3 && taskBtns[0]!.startsWith('tk:ack:'),
    texts(confirmed),
  );
  const taskId = Number(taskBtns[0]?.split(':')[2]);

  const again = await click(P, okData!);
  check('double confirm is idempotent', JSON.stringify(again).includes('already created'), texts(again));
  check(
    'exactly one task in db',
    (await container.prisma.task.count({ where: { createdAt: { gte: startedAt } } })) === 1,
  );

  const other = await click(TEJA, `tk:done:${taskId}`);
  check('non-assignee cannot mark done', JSON.stringify(other).includes('Only the person'), texts(other));

  const ack = await click(RAVI, `tk:ack:${taskId}`, dm?.payload.reply_markup);
  check(
    'ack notifies principal',
    ack.some(
      (o) =>
        o.method === 'sendMessage' &&
        o.payload.chat_id === P &&
        String(o.payload.text).includes('Acknowledged'),
    ),
    texts(ack),
  );
  const ack2 = await click(RAVI, `tk:ack:${taskId}`);
  check('second ack is a no-op', !ack2.some((o) => o.method === 'sendMessage'), texts(ack2));

  const pick = await send(PA, '/assign Ask Ravi to update the timetable by tomorrow');
  const pickBtns = buttons(pick.find((o) => o.method === 'sendMessage'));
  check(
    'ambiguous name → pick list',
    pickBtns.filter((d) => d.startsWith('as:pk:')).length === 2,
    texts(pick),
  );
  const picked = await click(
    PA,
    pickBtns.find((d) => d.endsWith(':2044'))!,
  );
  const ok2 = buttons(picked.find((o) => o.method === 'editMessageText')).find((d) => d.startsWith('as:ok:'));
  const created2 = await click(PA, ok2!);
  check(
    'PA task DM to 2044',
    created2.some((o) => o.method === 'sendMessage' && o.payload.chat_id === TEJA),
    texts(created2),
  );
  const t2 = await container.prisma.task.findFirst({ where: { assigneeEmpId: '2044' } });
  check(
    'PA task stored as principal via pa',
    t2?.assignedBy === '1001' && t2?.assignedVia === 'pa' && t2?.createdBy === '1002',
    t2,
  );

  const plain = await send(P, 'assign Dr Ravikumar to review the lab budget by next Monday');
  const plainCard = plain.find((o) => o.method === 'sendMessage');
  check(
    'plain message from principal → confirm card for Ravi Kumar',
    buttons(plainCard).some((d) => d.startsWith('as:ok:')) &&
      String(plainCard?.payload.text).includes('Ravi Kumar (2041'),
    texts(plain),
  );
  const empPlain = texts(await send(RAVI, 'assign Dr Ravikumar something')).join();
  check(
    'plain message from employee → help, no assignment',
    empPlain.includes('/mytasks') && !empPlain.includes('Confirm'),
    empPlain,
  );

  const mine = texts(await send(RAVI, '/mytasks')).join();
  check('/mytasks shows task', mine.includes('NAAC'), mine);
  const pending = texts(await send(PA, '/pending')).join();
  check('/pending grouped', pending.includes('Ravi Kumar') && pending.includes('Ravi Teja'), pending);
  const empPending = texts(await send(RAVI, '/pending')).join();
  check('employee cannot /pending', empPending.includes('permission'), empPending);

  const done = await click(TEJA, `tk:done:${t2!.id}`);
  const notified = done
    .filter((o) => o.method === 'sendMessage')
    .map((o) => o.payload.chat_id)
    .sort();
  check('done notifies PA and principal', JSON.stringify(notified) === JSON.stringify([P, PA]), texts(done));

  const audits = await container.prisma.auditLog.groupBy({
    by: ['action'],
    where: { createdAt: { gte: startedAt } },
    _count: true,
  });
  process.stdout.write(`audit_log: ${JSON.stringify(audits.map((a) => [a.action, a._count]))}\n`);
  check('audit rows written', audits.length === 3);
  check(
    'notifications logged',
    (await container.prisma.notificationLog.count({ where: { sentAt: { gte: startedAt } } })) >= 5,
  );

  process.stdout.write(failures ? `\n${failures} FAILED\n` : '\nALL PASSED\n');
}

main()
  .catch((err) => {
    failures++;
    process.stderr.write(`${err?.stack ?? err}\n`);
  })
  .finally(async () => {
    await container.close();
    process.exit(failures ? 1 : 0);
  });
