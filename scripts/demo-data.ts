import { mkdirSync, readFileSync, rmSync, existsSync, writeFileSync } from 'node:fs';
/* eslint-disable no-console -- command-line script that reports progress */
import { PrismaClient, type Prisma, type Priority, type TaskStatus } from '@prisma/client';

const IDS_FILE = 'data/demo-ids.json';
const PRINCIPAL = '1001';
const PA = '1002';

interface DemoIds {
  employees: string[];
  tasks: number[];
  intakes: number[];
  meetings: number[];
  series: number[];
  updates: number[];
  audit: number[];
  aliases: number[];
}

const prisma = new PrismaClient();
const now = new Date();
const hours = (h: number) => new Date(now.getTime() + h * 3600_000);
const days = (d: number, hourIst = 17) => {
  const ist = new Date(now.getTime() + 330 * 60_000);
  ist.setUTCDate(ist.getUTCDate() + d);
  ist.setUTCHours(hourIst, 0, 0, 0);
  return new Date(ist.getTime() - 330 * 60_000);
};

async function remove(): Promise<void> {
  if (!existsSync(IDS_FILE)) {
    console.log('No demo data recorded.');
    return;
  }
  const ids = JSON.parse(readFileSync(IDS_FILE, 'utf8')) as DemoIds;
  await prisma.$transaction(async (t) => {
    await t.officeUpdate.deleteMany({ where: { id: { in: ids.updates } } });
    await t.intakeMessage.deleteMany({ where: { id: { in: ids.intakes } } });
    await t.task.deleteMany({ where: { id: { in: ids.tasks } } });
    await t.followup.deleteMany({ where: { meetingId: { in: ids.meetings } } });
    await t.meeting.deleteMany({ where: { id: { in: ids.meetings } } });
    await t.meetingSeries.deleteMany({ where: { id: { in: ids.series }, meetings: { none: {} } } });
    await t.auditLog.deleteMany({ where: { id: { in: ids.audit } } });
    await t.nameAlias.deleteMany({ where: { id: { in: ids.aliases } } });
    await t.task.deleteMany({ where: { assigneeEmpId: { in: ids.employees } } });
    await t.employee.deleteMany({ where: { empId: { in: ids.employees } } });
  });
  rmSync(IDS_FILE);
  console.log(`Removed demo data: ${ids.tasks.length} tasks, ${ids.meetings.length} meetings, ${ids.intakes.length} inbox messages, ${ids.employees.length} staff.`);
}

async function add(): Promise<void> {
  if (existsSync(IDS_FILE)) {
    console.log('Demo data is already loaded. Run `npm run demo -- --remove` first to reload it.');
    return;
  }
  const ids: DemoIds = { employees: [], tasks: [], intakes: [], meetings: [], series: [], updates: [], audit: [], aliases: [] };

  await prisma.$transaction(
    async (t) => {
      const staff = [
        { empId: '2101', name: 'Lakshmi Narayana', department: 'EEE', designation: 'Head of Department', phone: '9000002101' },
        { empId: '2102', name: 'Farhana Begum', department: 'Library', designation: 'Librarian', phone: '9000002102' },
        { empId: '2103', name: 'Kiran Rao', department: 'Placements', designation: 'Training & Placement Officer', phone: '9000002103' },
      ];
      for (const s of staff) {
        if (await t.employee.findUnique({ where: { empId: s.empId } })) continue;
        await t.employee.create({ data: { ...s, role: 'employee', notificationPref: { create: {} } } });
        ids.employees.push(s.empId);
      }

      const audit = async (actor: string | null, action: string, entity: string, entityId: string | number, after: object, at: Date, channel: 'telegram' | 'dashboard' | 'system' = 'dashboard') => {
        const a = await t.auditLog.create({
          data: { actorEmpId: actor, action, entity, entityId: String(entityId), after: after as Prisma.InputJsonObject, channel, createdAt: at },
        });
        ids.audit.push(a.id);
      };

      const task = async (o: {
        title: string;
        to: string;
        status: TaskStatus;
        due: Date | null;
        priority?: Priority;
        via?: 'direct' | 'pa' | 'meeting';
        createdHoursAgo?: number;
        description?: string;
        followupId?: number;
        notes?: { by: string; status: TaskStatus; note: string; hoursAgo: number }[];
      }) => {
        const createdAt = hours(-(o.createdHoursAgo ?? 30));
        const done = o.status === 'done';
        const row = await t.task.create({
          data: {
            title: o.title,
            description: o.description ?? null,
            assignedBy: PRINCIPAL,
            assignedVia: o.via ?? 'pa',
            createdBy: o.via === 'direct' ? PRINCIPAL : PA,
            assigneeEmpId: o.to,
            dueAt: o.due,
            priority: o.priority ?? 'medium',
            status: o.status,
            followupId: o.followupId ?? null,
            completedAt: done ? hours(-(o.notes?.at(-1)?.hoursAgo ?? 5)) : null,
            createdAt,
          },
        });
        ids.tasks.push(row.id);
        await t.taskUpdate.create({ data: { taskId: row.id, empId: row.createdBy, status: 'open', note: 'created', createdAt } });
        for (const n of o.notes ?? []) {
          await t.taskUpdate.create({ data: { taskId: row.id, empId: n.by, status: n.status, note: n.note, createdAt: hours(-n.hoursAgo) } });
          await audit(n.by, 'task.status_changed', 'task', row.id, { status: n.status, note: n.note }, hours(-n.hoursAgo), 'telegram');
        }
        await audit(row.createdBy, 'task.created', 'task', row.id, { title: row.title }, createdAt);
        return row;
      };

      // ---- Tasks across departments and every status
      await task({ title: 'Compile NAAC criterion 3 research data', to: '2041', status: 'in_progress', due: days(3), priority: 'high', notes: [{ by: '2041', status: 'ack', note: '', hoursAgo: 26 }, { by: '2041', status: 'in_progress', note: 'Collected 60% of publication records', hoursAgo: 6 }] });
      await task({ title: 'Submit lab equipment budget for 2027', to: '2045', status: 'open', due: days(-1), priority: 'high', createdHoursAgo: 70 });
      await task({ title: 'Publish revised mid-semester exam timetable', to: '2043', status: 'blocked', due: days(0, 18), priority: 'critical', notes: [{ by: '2043', status: 'ack', note: '', hoursAgo: 20 }, { by: '2043', status: 'blocked', note: 'Waiting for HoDs to confirm lab slots', hoursAgo: 3 }] });
      await task({ title: 'Prepare IQAC annual quality report draft', to: '2044', status: 'ack', due: days(6), notes: [{ by: '2044', status: 'ack', note: '', hoursAgo: 10 }] });
      await task({ title: 'Arrange guest lecture on VLSI design', to: '2042', status: 'done', due: days(-2), via: 'direct', createdHoursAgo: 120, notes: [{ by: '2042', status: 'ack', note: '', hoursAgo: 100 }, { by: '2042', status: 'done', note: 'Lecture held on Thursday, 92 students attended', hoursAgo: 40 }] });
      await task({ title: 'Collect pending fee reports from all departments', to: '2045', status: 'done', due: days(-1), createdHoursAgo: 90, notes: [{ by: '2045', status: 'done', note: 'All reports received and filed', hoursAgo: 20 }] });
      await task({ title: 'Inspect seminar hall projector and sound system', to: '2048', status: 'open', due: days(1, 11), priority: 'medium', createdHoursAgo: 40 });
      await task({ title: 'Update mechanical workshop safety register', to: '2046', status: 'in_progress', due: days(-3), priority: 'high', createdHoursAgo: 160, notes: [{ by: '2046', status: 'in_progress', note: 'Half the machines checked', hoursAgo: 50 }] });
      await task({ title: 'Send placement drive schedule to final-year students', to: '2103', status: 'open', due: days(0, 16), priority: 'high', createdHoursAgo: 8 });
      await task({ title: 'Renew e-journal subscriptions (IEEE, Springer)', to: '2102', status: 'ack', due: days(9), priority: 'low', notes: [{ by: '2102', status: 'ack', note: '', hoursAgo: 4 }] });
      await task({ title: 'Finalise EEE lab upgrade proposal', to: '2101', status: 'open', due: days(4), createdHoursAgo: 50 });
      await task({ title: 'Mathematics bridge course plan for first years', to: '2047', status: 'done', due: days(2), createdHoursAgo: 60, notes: [{ by: '2047', status: 'done', note: 'Plan shared with first-year coordinator', hoursAgo: 2 }] });
      await task({ title: 'Prepare AICTE approval documents', to: '2041', status: 'open', due: days(12), priority: 'critical', via: 'direct', createdHoursAgo: 3 });
      await task({ title: 'Old circular reprint', to: '2043', status: 'cancelled', due: null, createdHoursAgo: 200 });
      const extA = await task({ title: 'Submit Civil department accreditation file', to: '2048', status: 'in_progress', due: days(1), priority: 'high', createdHoursAgo: 100, notes: [{ by: '2048', status: 'in_progress', note: 'Awaiting two faculty CVs', hoursAgo: 12 }] });
      const extB = await task({ title: 'Digitise library accession register', to: '2102', status: 'open', due: days(2), createdHoursAgo: 72 });
      const extC = await task({ title: 'Placement brochure 2027 design', to: '2103', status: 'in_progress', due: days(6), createdHoursAgo: 150 });

      // ---- Extension requests
      await t.extensionRequest.create({ data: { taskId: extA.id, requestedBy: '2048', newDueAt: days(5), reason: 'Two faculty members are on leave until Wednesday', createdAt: hours(-2) } });
      await t.extensionRequest.create({ data: { taskId: extB.id, requestedBy: '2102', newDueAt: days(9), reason: 'Scanner under repair this week', createdAt: hours(-5) } });
      await t.extensionRequest.create({
        data: { taskId: extC.id, requestedBy: '2103', newDueAt: days(6), reason: 'Waiting for company logos', status: 'approved', decidedBy: PA, decidedAt: hours(-24), createdAt: hours(-30) },
      });
      await audit('2048', 'extension.requested', 'task', extA.id, { reason: 'Two faculty members are on leave until Wednesday' }, hours(-2), 'telegram');
      await audit(PA, 'extension.approved', 'task', extC.id, {}, hours(-24));

      // ---- Principal's messages (review inbox)
      const intake = await t.intakeMessage.create({
        data: {
          fromEmpId: PRINCIPAL,
          source: 'telegram_text',
          rawText:
            'Sunita, a few things. Ask Ravi Kumar to get the department timetable clash report by Thursday, it is urgent. Priya Sharma should coordinate the women in engineering seminar next week. Meena in accounts must send the scholarship disbursement list by tomorrow. And someone from transport should check the new bus route.',
          summary: 'Timetable clash report, WIE seminar, scholarship list and bus route check.',
          status: 'ready',
          processedAt: hours(-1),
          createdAt: hours(-1.2),
        },
      });
      ids.intakes.push(intake.id);
      await t.taskProposal.createMany({
        data: [
          { intakeId: intake.id, seq: 1, title: 'Send department timetable clash report', mentionedName: 'Ravi Kumar', duePhrase: 'by Thursday', dueAt: days(3), priority: 'high', matchKind: 'multiple', candidateEmpIds: ['2041', '2046'] },
          { intakeId: intake.id, seq: 2, title: 'Coordinate the Women in Engineering seminar', mentionedName: 'Priya Sharma', duePhrase: 'next week', dueAt: days(8), matchKind: 'multiple', candidateEmpIds: ['2042', '2047'] },
          { intakeId: intake.id, seq: 3, title: 'Send scholarship disbursement list', mentionedName: 'Meena', departmentHint: 'Accounts', duePhrase: 'by tomorrow', dueAt: days(1), matchKind: 'single', candidateEmpIds: ['2045'] },
          { intakeId: intake.id, seq: 4, title: 'Check the new college bus route', mentionedName: 'someone from transport', matchKind: 'none', candidateEmpIds: [] },
        ],
      });
      await audit(null, 'intake.processed', 'intake', intake.id, { items: 4 }, hours(-1), 'system');

      const failed = await t.intakeMessage.create({
        data: {
          fromEmpId: PRINCIPAL,
          source: 'telegram_voice',
          telegramFileId: 'demo-missing-file',
          audioDurationSec: 34,
          status: 'failed',
          error: 'Transcription failed. It will be retried.',
          attempts: 4,
          createdAt: hours(-3),
        },
      });
      ids.intakes.push(failed.id);

      // ---- Office updates
      for (const u of [
        { authorEmpId: PA, body: 'NAAC peer team visit confirmed for the 21st. All HoDs to keep criterion files ready by the 18th.', important: true, createdAt: hours(-4) },
        { authorEmpId: PA, body: 'Accounts has received all fee reports. Scholarship list pending from Meena.', important: false, createdAt: hours(-20) },
        { authorEmpId: PRINCIPAL, body: 'Well done to ECE for the VLSI guest lecture — excellent turnout.', important: false, createdAt: hours(-30) },
      ]) {
        const r = await t.officeUpdate.create({ data: u });
        ids.updates.push(r.id);
      }

      // ---- Meetings
      const series = await t.meetingSeries.create({ data: { name: 'Demo: HoDs weekly review', memberEmpIds: ['2041', '2042', '2046', '2048', '2101'] } });
      const series2 = await t.meetingSeries.create({ data: { name: 'Demo: Placement committee', memberEmpIds: ['2103', '2041', '2101'] } });
      const series3 = await t.meetingSeries.create({ data: { name: 'Demo: Exam cell review', memberEmpIds: ['2043', '2044'] } });
      ids.series.push(series.id, series2.id, series3.id);

      const attendees = (list: string[]) => ({ create: list.map((empId) => ({ empId })) });
      const item = (key: string, title: string, owners: string[], due: Date | null, priority: Priority, extra: Partial<{ ownerName: string; matchKind: 'none' | 'single' | 'multiple'; candidateEmpIds: string[]; duePhrase: string }> = {}) => ({
        key,
        title,
        ownerName: extra.ownerName ?? null,
        ownerEmpIds: owners,
        matchKind: extra.matchKind ?? 'single',
        candidateEmpIds: extra.candidateEmpIds ?? owners,
        departmentHint: null,
        duePhrase: extra.duePhrase ?? null,
        dueAt: due?.toISOString() ?? null,
        priority,
      });

      // Approved meeting last week, with tasks created from it
      const approvedDoc = {
        crux: 'NAAC preparation is behind schedule in two departments. The committee agreed weekly checkpoints and assigned owners for the criterion files and the seminar hall upgrade.',
        keyPoints: ['Criterion 3 data is about 60% complete', 'Seminar hall audio is unreliable for large events', 'EEE lab upgrade proposal needs vendor quotes'],
        decisions: ['Weekly NAAC checkpoint every Monday at 10 am', 'Seminar hall audio to be replaced before the NAAC visit'],
        actionItems: [
          item('a1', 'Get two quotations for seminar hall audio', ['2048'], days(2), 'high'),
          item('a2', 'Collect vendor quotes for EEE lab upgrade', ['2101', '2041'], days(4), 'medium'),
        ],
        openQuestions: ['Can the NAAC mock visit happen before the 15th?'],
        nextAgenda: ['Review NAAC criterion 3 progress', 'Compare seminar hall audio quotations'],
      };
      const past = await t.meeting.create({
        data: {
          seriesId: series.id,
          title: 'HoDs weekly review',
          scheduledAt: days(-7, 10),
          status: 'approved',
          notes: 'Typed notes from the meeting…',
          momJson: approvedDoc as unknown as Prisma.InputJsonObject,
          editedBy: PA,
          approvedBy: PRINCIPAL,
          approvedAt: days(-6, 12),
          approvalRequestedAt: days(-6, 9),
          attendees: attendees(['2041', '2042', '2046', '2048', '2101']),
        },
      });
      ids.meetings.push(past.id);
      for (const ai of approvedDoc.actionItems) {
        for (const owner of ai.ownerEmpIds) {
          const f = await t.followup.create({ data: { meetingId: past.id, seriesId: series.id, type: 'action_item', title: ai.title, ownerEmpId: owner, dueAt: ai.dueAt ? new Date(ai.dueAt) : null, priority: ai.priority } });
          await task({ title: ai.title, to: owner, status: 'open', due: ai.dueAt ? new Date(ai.dueAt) : null, priority: ai.priority, via: 'meeting', followupId: f.id, description: 'From the meeting: HoDs weekly review', createdHoursAgo: 6 * 24 });
        }
      }
      await audit(PRINCIPAL, 'meeting.approved', 'meeting', past.id, { tasks: 3 }, days(-6, 12));

      // Upcoming meeting in the same series: shows carried-forward items
      const next = await t.meeting.create({
        data: {
          seriesId: series.id,
          title: 'HoDs weekly review',
          scheduledAt: days(1, 10),
          agenda: '• Review NAAC criterion 3 progress\n• Compare seminar hall audio quotations\n• Follow up: EEE lab vendor quotes',
          attendees: attendees(['2041', '2042', '2046', '2048', '2101']),
        },
      });
      ids.meetings.push(next.id);

      // Draft from AI, still needs the PA to choose a "Priya Sharma"
      const draft = await t.meeting.create({
        data: {
          seriesId: series3.id,
          title: 'Exam cell review',
          scheduledAt: days(0, 9),
          status: 'draft',
          transcript:
            'Principal: Good morning. Anil, where are we on the mid-semester timetable? Anil: Two labs clash on Wednesday, I need HoDs to confirm slots. Principal: Priya Sharma should help with the invigilation roster. Ravi Teja, the IQAC report draft must reach me by next Monday...',
          momJson: {
            crux: 'The mid-semester timetable is blocked by two lab clashes. Invigilation duties will be rostered this week and the IQAC report draft is due next Monday.',
            keyPoints: ['Two lab slots clash on Wednesday', 'Invigilation roster not yet prepared', 'IQAC annual report draft in progress'],
            decisions: ['HoDs to confirm lab slots by tomorrow noon'],
            actionItems: [
              item('d1', 'Resolve Wednesday lab slot clashes', ['2043'], days(1, 12), 'critical', { ownerName: 'Anil' }),
              item('d2', 'Prepare the invigilation roster', [], days(3), 'high', { ownerName: 'Priya Sharma', matchKind: 'multiple', candidateEmpIds: ['2042', '2047'], duePhrase: 'this week' }),
              item('d3', 'Send IQAC annual report draft to the Principal', ['2044'], days(7, 10), 'medium', { ownerName: 'Ravi Teja', duePhrase: 'next Monday' }),
            ],
            openQuestions: ['Should practical exams move to the following week?'],
            nextAgenda: ['Confirm final timetable', 'Review invigilation roster'],
          } as Prisma.InputJsonObject,
          audioFileIds: ['tg:demo-part-1', 'tg:demo-part-2'],
          attendees: attendees(['2043', '2044', '2042']),
        },
      });
      ids.meetings.push(draft.id);
      await audit(null, 'meeting.processed', 'meeting', draft.id, { actionItems: 3, needsOwner: 1 }, hours(-0.5), 'system');

      // Draft awaiting the Principal's approval
      const awaiting = await t.meeting.create({
        data: {
          seriesId: series2.id,
          title: 'Placement committee',
          scheduledAt: days(-1, 15),
          status: 'draft',
          approvalRequestedAt: hours(-3),
          editedBy: PA,
          notes: 'Infosys and TCS confirmed. Need mock interviews for CSE and EEE. Brochure delayed.',
          momJson: {
            crux: 'Two recruiters are confirmed for next month. Mock interviews will be run for CSE and EEE students and the brochure must be finished this week.',
            keyPoints: ['Infosys and TCS confirmed campus drives', 'Mock interview panels needed', 'Placement brochure delayed'],
            decisions: ['Mock interviews on two Saturdays before the drives'],
            actionItems: [
              item('p1', 'Organise mock interview panels for CSE and EEE', ['2041', '2101'], days(5), 'high'),
              item('p2', 'Finish the placement brochure', ['2103'], days(3), 'medium'),
            ],
            openQuestions: [],
            nextAgenda: ['Mock interview feedback'],
          } as Prisma.InputJsonObject,
          attendees: attendees(['2103', '2041', '2101']),
        },
      });
      ids.meetings.push(awaiting.id);
      await audit(PA, 'meeting.approval_requested', 'meeting', awaiting.id, {}, hours(-3));

      // Scheduled meeting later this week (nothing captured yet)
      const later = await t.meeting.create({
        data: {
          seriesId: series2.id,
          title: 'Placement committee',
          scheduledAt: days(4, 15),
          agenda: '• Mock interview feedback\n• Recruiter logistics',
          attendees: attendees(['2103', '2041', '2101']),
        },
      });
      ids.meetings.push(later.id);

      // Remembered name choice (shows "Chosen before" on cards)
      const alias = await t.nameAlias.upsert({
        where: { alias_empId: { alias: 'priyasharma', empId: '2042' } },
        create: { alias: 'priyasharma', empId: '2042', confirmCount: 2, lastConfirmedBy: PA, lastConfirmedAt: days(-10) },
        update: {},
      });
      if (alias.confirmCount === 2) ids.aliases.push(alias.id);

      await audit(PA, 'update.posted', 'update', ids.updates[0]!, { important: true }, hours(-4));
    },
    { timeout: 60_000 },
  );

  mkdirSync('data', { recursive: true });
  writeFileSync(IDS_FILE, JSON.stringify(ids, null, 2));
  console.log(`Demo data loaded: ${ids.tasks.length} tasks, ${ids.meetings.length} meetings, 2 inbox messages, 3 extension requests, ${ids.updates.length} updates, ${ids.employees.length} extra staff.`);
  console.log('Remove it later with: npm run demo -- --remove');
}

(process.argv.includes('--remove') ? remove() : add())
  .catch((err: unknown) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
