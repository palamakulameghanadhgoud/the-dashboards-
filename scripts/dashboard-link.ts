import { loadEnv, dashboardBaseUrl } from '../src/config/env.js';
import { createPrisma } from '../src/db/prisma.js';
import { createRedis, redisKeyValueStore } from '../src/db/redis.js';
import { auditRepository } from '../src/modules/audit/repository.js';
import { createAuditService } from '../src/modules/audit/service.js';
import { createDashboardAuth } from '../src/modules/auth/dashboard-auth.js';
import { employeeRepository } from '../src/modules/employees/repository.js';
import { createEmployeeService } from '../src/modules/employees/service.js';

const empId = process.argv[2];
if (!empId) {
  process.stderr.write('Usage: npm run dashboard:link -- <emp_id>\n');
  process.exit(1);
}

const env = loadEnv();
const prisma = createPrisma();
const redis = createRedis(env.REDIS_URL);
const kv = redisKeyValueStore(redis);
const audit = createAuditService(auditRepository);
const employees = createEmployeeService({
  db: prisma,
  tx: (fn) => prisma.$transaction((t) => fn(t)),
  repo: employeeRepository,
  audit,
  kv,
});
const auth = createDashboardAuth({ db: prisma, kv, employees, audit, dashboardUrl: dashboardBaseUrl(env) });

try {
  const emp = await employees.getById(empId);
  if (!emp) throw new Error(`No employee ${empId}`);
  process.stdout.write(`${await auth.createLoginLink(emp)}\n`);
} catch (err) {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
  redis.disconnect();
}
