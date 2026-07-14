const initSqlJs = require('sql.js');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

// Ensure .env is loaded (necessary when run in standalone scripts/schedulers)
require('dotenv').config();

const DB_PATH = path.join(__dirname, 'data.db');

let db = null;
let pool = null;
let dbReady = null;

const usePostgres = process.env.USE_POSTGRES === '1';

/**
 * Translate table DDL SQL to PostgreSQL compatibility
 */
function translateCreateTableSql(sql) {
  let s = sql;
  
  // Replace SQLite specific autoincrement primary key with Postgres SERIAL
  s = s.replace(/INTEGER PRIMARY KEY AUTOINCREMENT/gi, 'SERIAL PRIMARY KEY');
  
  // Convert datetime('now', 'localtime') or similar defaults
  s = s.replace(/DEFAULT\s*\(datetime\('now',\s*'localtime'\)\)/gi, 'DEFAULT CURRENT_TIMESTAMP');
  s = s.replace(/datetime\('now',\s*'localtime'\)/gi, 'CURRENT_TIMESTAMP');
  s = s.replace(/datetime\('now'\)/gi, 'CURRENT_TIMESTAMP');
  
  // Map SQLite TEXT columns representing timestamps/dates to proper Postgres TIMESTAMP type
  s = s.replace(/created_at TEXT/gi, 'created_at TIMESTAMP');
  s = s.replace(/updated_at TEXT/gi, 'updated_at TIMESTAMP');
  s = s.replace(/timestamp TEXT/gi, 'timestamp TIMESTAMP');
  s = s.replace(/completed_at TEXT/gi, 'completed_at TIMESTAMP');
  s = s.replace(/resolved_at TEXT/gi, 'resolved_at TIMESTAMP');
  s = s.replace(/expires_at TEXT/gi, 'expires_at TIMESTAMP');
  s = s.replace(/approved_at TEXT/gi, 'approved_at TIMESTAMP');
  s = s.replace(/verified_at TEXT/gi, 'verified_at TIMESTAMP');
  
  // Translate SQLite check constraint containing NULL to a valid Postgres check constraint
  s = s.replace(/verification_status IN \(NULL,\s*/gi, "verification_status IS NULL OR verification_status IN (");

  return s;
}

/**
 * Translate general queries to PostgreSQL compatibility
 */
function translateQueryForPostgres(sql) {
  let s = sql;
  
  // 1. Translate INSERT OR IGNORE
  s = s.replace(/INSERT OR IGNORE INTO board_members/gi, 'INSERT INTO board_members');
  if (sql.toLowerCase().includes('board_members') && sql.toLowerCase().includes('insert') && !s.toLowerCase().includes('on conflict')) {
    s += ' ON CONFLICT (board_id, user_id) DO NOTHING';
  }

  // 2. Translate datetime functions
  s = s.replace(/datetime\('now',\s*'localtime'\)/gi, 'CURRENT_TIMESTAMP');
  s = s.replace(/datetime\('now'\)/gi, 'CURRENT_TIMESTAMP');

  // 3. Translate date functions with offsets
  s = s.replace(/date\('now',\s*'localtime',\s*'\+1 day'\)/gi, "(CURRENT_DATE + INTERVAL '1 day')");
  s = s.replace(/date\('now',\s*'\+1 day'\)/gi, "(CURRENT_DATE + INTERVAL '1 day')");
  s = s.replace(/date\('now',\s*'localtime'\)/gi, 'CURRENT_DATE');
  s = s.replace(/date\('now'\)/gi, 'CURRENT_DATE');

  // 4. Translate JULIANDAY comparisons to Postgres EPOCH extracts
  // JULIANDAY(t.completed_at) - JULIANDAY(t.created_at) -> EXTRACT(EPOCH FROM (CAST(t.completed_at AS TIMESTAMP) - CAST(t.created_at AS TIMESTAMP))) / 86400
  s = s.replace(/JULIANDAY\(([^)]+)\)\s*-\s*JULIANDAY\(([^)]+)\)/gi, "EXTRACT(EPOCH FROM (CAST($1 AS TIMESTAMP) - CAST($2 AS TIMESTAMP))) / 86400");

  // 5. Translate generic date(...) casting
  s = s.replace(/date\(([^)]+)\)/gi, 'CAST($1 AS DATE)');

  // 6. Convert ? to $1, $2, etc.
  let index = 1;
  s = s.replace(/\?/g, () => `$${index++}`);

  return s;
}

/**
 * Initialize the database (SQLite or PostgreSQL)
 */
async function initDb() {
  if (usePostgres) {
    if (pool) return pool;
    const { Pool } = require('pg');
    const connectionString = process.env.DATABASE_URL || process.env.POSTGRES_URL;
    if (!connectionString) {
      throw new Error('USE_POSTGRES is enabled but DATABASE_URL or POSTGRES_URL is not set in .env');
    }

    // Set custom type parsers for Postgres Date/Timestamp to return strings
    const pg = require('pg');
    pg.types.setTypeParser(1114, str => str); // TIMESTAMP
    pg.types.setTypeParser(1184, str => str); // TIMESTAMPTZ
    pg.types.setTypeParser(1082, str => str); // DATE

    pool = new Pool({ connectionString });

    // Test Postgres Connection
    await pool.query('SELECT NOW()');
    console.log('🗄️ Connected to PostgreSQL database');

    await initTables();
    await migrateSchema();
    await seedUsers();
    await seedDefaultBoard();

    return pool;
  } else {
    if (db) return db;
    const SQL = await initSqlJs();

    // Load existing database or create new
    if (fs.existsSync(DB_PATH)) {
      const buffer = fs.readFileSync(DB_PATH);
      db = new SQL.Database(buffer);
    } else {
      db = new SQL.Database();
    }

    db.run('PRAGMA foreign_keys = ON;');

    await initTables();
    await migrateSchema();
    await seedUsers();
    await seedDefaultBoard();
    saveDb();

    return db;
  }
}

// Promise that resolves when DB is ready
dbReady = initDb();

function getDb() {
  if (usePostgres) {
    if (!pool) throw new Error('Database not initialized — await dbReady first');
    return pool;
  } else {
    if (!db) throw new Error('Database not initialized — await dbReady first');
    return db;
  }
}

function saveDb() {
  if (usePostgres) return; // No-op for Postgres
  const data = db.export();
  const buffer = Buffer.from(data);
  fs.writeFileSync(DB_PATH, buffer);
}

async function executeSchemaQuery(sql) {
  if (usePostgres) {
    const translated = translateCreateTableSql(sql);
    await pool.query(translated);
  } else {
    db.run(sql);
  }
}

async function runIndexSql(sql) {
  if (usePostgres) {
    try {
      await pool.query(sql);
    } catch(e) {
      console.warn('Index creation skipped or failed (Postgres):', e.message);
    }
  } else {
    try {
      db.run(sql);
    } catch(e) {}
  }
}

async function initTables() {
  await executeSchemaQuery(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      display_name TEXT NOT NULL,
      role TEXT DEFAULT 'member' CHECK(role IN ('admin', 'verifier', 'member')),
      created_at TEXT DEFAULT (datetime('now', 'localtime'))
    )
  `);

  await executeSchemaQuery(`
    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL,
      created_at TEXT DEFAULT (datetime('now', 'localtime')),
      expires_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id)
    )
  `);

  await executeSchemaQuery(`
    CREATE TABLE IF NOT EXISTS boards (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      description TEXT DEFAULT '',
      report_time TEXT DEFAULT '23:30',
      status TEXT DEFAULT 'active' CHECK(status IN ('pending_approval', 'active', 'rejected')),
      rejection_reason TEXT DEFAULT NULL,
      approved_by INTEGER DEFAULT NULL,
      approved_at TEXT DEFAULT NULL,
      planned_start_date TEXT DEFAULT NULL,
      planned_end_date TEXT DEFAULT NULL,
      created_by INTEGER,
      created_at TEXT DEFAULT (datetime('now', 'localtime')),
      ai_reports_enabled INTEGER DEFAULT 1,
      type TEXT DEFAULT 'official',
      FOREIGN KEY (created_by) REFERENCES users(id),
      FOREIGN KEY (approved_by) REFERENCES users(id)
    )
  `);

  await executeSchemaQuery(`
    CREATE TABLE IF NOT EXISTS tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      board_id INTEGER DEFAULT 1,
      title TEXT NOT NULL,
      description TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'todo' CHECK(status IN ('todo', 'in_progress', 'done')),
      priority TEXT DEFAULT 'medium' CHECK(priority IN ('low', 'medium', 'high', 'critical')),
      due_date TEXT DEFAULT NULL,
      assigned_to INTEGER,
      created_by INTEGER,
      verification_status TEXT DEFAULT NULL CHECK(verification_status IN (NULL, 'pending_evaluation', 'verified', 'sent_back')),
      verified_by INTEGER DEFAULT NULL,
      verified_at TEXT DEFAULT NULL,
      verifier_comments TEXT DEFAULT NULL,
      completed_at TEXT DEFAULT NULL,
      business_value INTEGER DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now', 'localtime')),
      updated_at TEXT DEFAULT (datetime('now', 'localtime')),
      FOREIGN KEY (board_id) REFERENCES boards(id),
      FOREIGN KEY (assigned_to) REFERENCES users(id),
      FOREIGN KEY (created_by) REFERENCES users(id),
      FOREIGN KEY (verified_by) REFERENCES users(id)
    )
  `);

  await executeSchemaQuery(`
    CREATE TABLE IF NOT EXISTS activity_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      board_id INTEGER DEFAULT 1,
      task_id INTEGER,
      user_id INTEGER,
      action TEXT NOT NULL,
      details TEXT DEFAULT '',
      timestamp TEXT DEFAULT (datetime('now', 'localtime')),
      FOREIGN KEY (board_id) REFERENCES boards(id),
      FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE SET NULL,
      FOREIGN KEY (user_id) REFERENCES users(id)
    )
  `);

  await executeSchemaQuery(`
    CREATE TABLE IF NOT EXISTS task_notes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      content TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now', 'localtime')),
      updated_at TEXT DEFAULT (datetime('now', 'localtime')),
      FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id)
    )
  `);

  await executeSchemaQuery(`
    CREATE TABLE IF NOT EXISTS board_members (
      board_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      role TEXT DEFAULT 'member',
      PRIMARY KEY (board_id, user_id),
      FOREIGN KEY (board_id) REFERENCES boards(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id)
    )
  `);

  await executeSchemaQuery(`
    CREATE TABLE IF NOT EXISTS subtasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL,
      title TEXT NOT NULL,
      completed INTEGER DEFAULT 0,
      sort_order INTEGER DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now', 'localtime')),
      FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE
    )
  `);

  await executeSchemaQuery(`
    CREATE TABLE IF NOT EXISTS notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      type TEXT NOT NULL,
      title TEXT NOT NULL,
      message TEXT DEFAULT '',
      data TEXT DEFAULT '{}',
      is_read INTEGER DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now', 'localtime')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )
  `);

  await executeSchemaQuery(`
    CREATE TABLE IF NOT EXISTS audit_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      event_type TEXT NOT NULL,
      actor_id INTEGER,
      target_type TEXT,
      target_id INTEGER,
      details TEXT DEFAULT '',
      metadata TEXT DEFAULT '{}',
      timestamp TEXT DEFAULT (datetime('now', 'localtime')),
      FOREIGN KEY (actor_id) REFERENCES users(id)
    )
  `);

  await executeSchemaQuery(`
    CREATE TABLE IF NOT EXISTS task_verifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL,
      assigned_by INTEGER NOT NULL,
      assigned_to INTEGER NOT NULL,
      status TEXT DEFAULT 'pending' CHECK(status IN ('pending', 'verified', 'sent_back')),
      comments TEXT DEFAULT '',
      created_at TEXT DEFAULT (datetime('now', 'localtime')),
      resolved_at TEXT DEFAULT NULL,
      FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE,
      FOREIGN KEY (assigned_by) REFERENCES users(id),
      FOREIGN KEY (assigned_to) REFERENCES users(id)
    )
  `);

  await runIndexSql('CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, is_read)');
  await runIndexSql('CREATE INDEX IF NOT EXISTS idx_audit_log_type ON audit_log(event_type, timestamp)');
  await runIndexSql('CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status, verification_status)');
  await runIndexSql('CREATE INDEX IF NOT EXISTS idx_tasks_board ON tasks(board_id, status)');
  await runIndexSql('CREATE INDEX IF NOT EXISTS idx_tasks_assigned ON tasks(assigned_to, status)');
  await runIndexSql('CREATE INDEX IF NOT EXISTS idx_tasks_due ON tasks(due_date, status)');
  await runIndexSql('CREATE INDEX IF NOT EXISTS idx_activity_logs_board ON activity_logs(board_id, timestamp)');
}

/**
 * Migrate existing data: add new columns if they don't exist
 */
async function migrateSchema() {
  // Helper to check if column exists in a table
  async function hasColumn(table, column) {
    if (usePostgres) {
      try {
        const res = await pool.query(
          `SELECT column_name FROM information_schema.columns WHERE table_name = $1 AND column_name = $2`,
          [table, column]
        );
        return res.rows.length > 0;
      } catch(e) {
        return false;
      }
    } else {
      try {
        const cols = db.exec(`PRAGMA table_info(${table})`);
        if (cols.length > 0) {
          return cols[0].values.some(row => row[1] === column);
        }
      } catch(e) {}
      return false;
    }
  }

  async function runMigrationSql(sql) {
    if (usePostgres) {
      const translated = translateCreateTableSql(sql);
      await pool.query(translated);
    } else {
      db.run(sql);
    }
  }

  // ── Users table migrations ──
  if (!await hasColumn('users', 'role')) {
    console.log('🔄 Migrating users table: adding role column...');
    await runMigrationSql("ALTER TABLE users ADD COLUMN role TEXT DEFAULT 'member'");
    await runMigrationSql("UPDATE users SET role = 'admin' WHERE username = 'admin'");
  }

  // ── Boards table migrations ──
  if (!await hasColumn('boards', 'status')) {
    console.log('🔄 Migrating boards table: adding status column...');
    await runMigrationSql("ALTER TABLE boards ADD COLUMN status TEXT DEFAULT 'active'");
  }
  if (!await hasColumn('boards', 'rejection_reason')) {
    await runMigrationSql("ALTER TABLE boards ADD COLUMN rejection_reason TEXT DEFAULT NULL");
  }
  if (!await hasColumn('boards', 'approved_by')) {
    await runMigrationSql("ALTER TABLE boards ADD COLUMN approved_by INTEGER DEFAULT NULL");
  }
  if (!await hasColumn('boards', 'approved_at')) {
    await runMigrationSql("ALTER TABLE boards ADD COLUMN approved_at TEXT DEFAULT NULL");
  }
  if (!await hasColumn('boards', 'planned_start_date')) {
    await runMigrationSql("ALTER TABLE boards ADD COLUMN planned_start_date TEXT DEFAULT NULL");
  }
  if (!await hasColumn('boards', 'planned_end_date')) {
    await runMigrationSql("ALTER TABLE boards ADD COLUMN planned_end_date TEXT DEFAULT NULL");
  }
  if (!await hasColumn('boards', 'ai_reports_enabled')) {
    console.log('🔄 Migrating boards table: adding ai_reports_enabled column...');
    await runMigrationSql('ALTER TABLE boards ADD COLUMN ai_reports_enabled INTEGER DEFAULT 1');
  }

  // ── Tasks table migrations ──
  if (!await hasColumn('tasks', 'board_id')) {
    console.log('🔄 Migrating tasks table: adding board_id column...');
    await runMigrationSql('ALTER TABLE tasks ADD COLUMN board_id INTEGER DEFAULT 1');
  }
  if (!await hasColumn('tasks', 'priority')) {
    console.log('🔄 Migrating tasks: adding priority column...');
    await runMigrationSql("ALTER TABLE tasks ADD COLUMN priority TEXT DEFAULT 'medium'");
  }
  if (!await hasColumn('tasks', 'due_date')) {
    console.log('🔄 Migrating tasks: adding due_date column...');
    await runMigrationSql('ALTER TABLE tasks ADD COLUMN due_date TEXT DEFAULT NULL');
  }
  if (!await hasColumn('tasks', 'verification_status')) {
    console.log('🔄 Migrating tasks: adding verification columns...');
    await runMigrationSql("ALTER TABLE tasks ADD COLUMN verification_status TEXT DEFAULT NULL");
  }
  if (!await hasColumn('tasks', 'verified_by')) {
    await runMigrationSql("ALTER TABLE tasks ADD COLUMN verified_by INTEGER DEFAULT NULL");
  }
  if (!await hasColumn('tasks', 'verified_at')) {
    await runMigrationSql("ALTER TABLE tasks ADD COLUMN verified_at TEXT DEFAULT NULL");
  }
  if (!await hasColumn('tasks', 'verifier_comments')) {
    await runMigrationSql("ALTER TABLE tasks ADD COLUMN verifier_comments TEXT DEFAULT NULL");
  }
  if (!await hasColumn('tasks', 'completed_at')) {
    await runMigrationSql("ALTER TABLE tasks ADD COLUMN completed_at TEXT DEFAULT NULL");
    await runMigrationSql("UPDATE tasks SET completed_at = updated_at WHERE status = 'done' AND completed_at IS NULL");
  }
  if (!await hasColumn('tasks', 'business_value')) {
    await runMigrationSql("ALTER TABLE tasks ADD COLUMN business_value INTEGER DEFAULT 0");
  }

  // ── Git integration columns for tasks ──
  if (!await hasColumn('tasks', 'git_branch')) {
    console.log('🔄 Migrating tasks table: adding git_branch column...');
    await runMigrationSql("ALTER TABLE tasks ADD COLUMN git_branch TEXT DEFAULT NULL");
  }
  if (!await hasColumn('tasks', 'git_branch_status')) {
    await runMigrationSql("ALTER TABLE tasks ADD COLUMN git_branch_status TEXT DEFAULT NULL");
  }
  if (!await hasColumn('tasks', 'git_branch_error')) {
    await runMigrationSql("ALTER TABLE tasks ADD COLUMN git_branch_error TEXT DEFAULT NULL");
  }

  // ── Git integration columns for boards ──
  if (!await hasColumn('boards', 'git_server_url')) {
    console.log('🔄 Migrating boards table: adding git_server_url column...');
    await runMigrationSql("ALTER TABLE boards ADD COLUMN git_server_url TEXT DEFAULT NULL");
  }
  if (!await hasColumn('boards', 'repo_path')) {
    await runMigrationSql("ALTER TABLE boards ADD COLUMN repo_path TEXT DEFAULT NULL");
  }
  if (!await hasColumn('boards', 'type')) {
    console.log('🔄 Migrating boards table: adding type column...');
    await runMigrationSql("ALTER TABLE boards ADD COLUMN type TEXT DEFAULT 'official'");
  }

  // ── New migrations for Project Portfolio, Divisions, and Delays ──
  if (!await hasColumn('boards', 'production_server_url')) {
    await runMigrationSql("ALTER TABLE boards ADD COLUMN production_server_url TEXT DEFAULT NULL");
  }
  if (!await hasColumn('boards', 'production_repo_path')) {
    await runMigrationSql("ALTER TABLE boards ADD COLUMN production_repo_path TEXT DEFAULT NULL");
  }
  if (!await hasColumn('boards', 'division')) {
    await runMigrationSql("ALTER TABLE boards ADD COLUMN division TEXT DEFAULT NULL");
  }
  if (!await hasColumn('boards', 'extended_end_date')) {
    await runMigrationSql("ALTER TABLE boards ADD COLUMN extended_end_date TEXT DEFAULT NULL");
  }
  if (!await hasColumn('boards', 'delay_reason')) {
    await runMigrationSql("ALTER TABLE boards ADD COLUMN delay_reason TEXT DEFAULT NULL");
  }
  if (!await hasColumn('boards', 'secondary_owner_id')) {
    await runMigrationSql("ALTER TABLE boards ADD COLUMN secondary_owner_id INTEGER DEFAULT NULL");
  }
  if (!await hasColumn('tasks', 'secondary_assignee')) {
    await runMigrationSql("ALTER TABLE tasks ADD COLUMN secondary_assignee INTEGER DEFAULT NULL");
  }

  // ── New tables ──
  await executeSchemaQuery(`
    CREATE TABLE IF NOT EXISTS division_reviewers (
      division TEXT NOT NULL,
      user_id INTEGER NOT NULL,
      PRIMARY KEY (division, user_id),
      FOREIGN KEY (user_id) REFERENCES users(id)
    )
  `);

  await executeSchemaQuery(`
    CREATE TABLE IF NOT EXISTS monthly_reports (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      month TEXT NOT NULL,
      content TEXT NOT NULL,
      status TEXT DEFAULT 'pending' CHECK(status IN ('pending', 'reviewed')),
      review_comments TEXT DEFAULT '',
      reviewed_by INTEGER DEFAULT NULL,
      reviewed_at TEXT DEFAULT NULL,
      created_at TEXT DEFAULT (datetime('now', 'localtime')),
      FOREIGN KEY (user_id) REFERENCES users(id),
      FOREIGN KEY (reviewed_by) REFERENCES users(id)
    )
  `);

  // ── Activity logs migrations ──
  if (!await hasColumn('activity_logs', 'board_id')) {
    console.log('🔄 Migrating activity_logs table: adding board_id column...');
    await runMigrationSql('ALTER TABLE activity_logs ADD COLUMN board_id INTEGER DEFAULT 1');
  }
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function verifyPassword(password, stored) {
  const [salt, hash] = stored.split(':');
  const test = crypto.scryptSync(password, salt, 64).toString('hex');
  return hash === test;
}

async function seedUsers() {
  let count = 0;
  if (usePostgres) {
    const res = await pool.query('SELECT COUNT(*) as c FROM users');
    count = parseInt(res.rows[0].c, 10);
  } else {
    const result = db.exec('SELECT COUNT(*) as c FROM users');
    count = result[0]?.values[0]?.[0] || 0;
  }
  if (count > 0) return;

  const defaultUsers = [
    { username: 'admin',   password: 'admin123',   display_name: 'Admin',   role: 'admin' },
    { username: 'alice',   password: 'alice123',   display_name: 'Alice',   role: 'member' },
    { username: 'bob',     password: 'bob123',     display_name: 'Bob',     role: 'member' },
    { username: 'charlie', password: 'charlie123', display_name: 'Charlie', role: 'verifier' },
    { username: 'diana',   password: 'diana123',   display_name: 'Diana',   role: 'member' },
    { username: 'evan',    password: 'evan123',    display_name: 'Evan',    role: 'member' },
  ];

  if (usePostgres) {
    for (const u of defaultUsers) {
      await pool.query(
        'INSERT INTO users (username, password_hash, display_name, role) VALUES ($1, $2, $3, $4)',
        [u.username, hashPassword(u.password), u.display_name, u.role]
      );
    }
  } else {
    const stmt = db.prepare(
      'INSERT INTO users (username, password_hash, display_name, role) VALUES (?, ?, ?, ?)'
    );
    for (const u of defaultUsers) {
      stmt.run([u.username, hashPassword(u.password), u.display_name, u.role]);
    }
    stmt.free();
  }

  console.log('✅ Seeded 6 default users (admin, verifier, members)');
}

async function seedDefaultBoard() {
  let count = 0;
  if (usePostgres) {
    const res = await pool.query('SELECT COUNT(*) as c FROM boards');
    count = parseInt(res.rows[0].c, 10);
  } else {
    const result = db.exec('SELECT COUNT(*) as c FROM boards');
    count = result[0]?.values[0]?.[0] || 0;
  }

  if (count > 0) {
    let memberCount = 0;
    if (usePostgres) {
      const res = await pool.query('SELECT COUNT(*) as c FROM board_members WHERE board_id = 1');
      memberCount = parseInt(res.rows[0].c, 10);
    } else {
      const memberResult = db.exec('SELECT COUNT(*) as c FROM board_members WHERE board_id = 1');
      memberCount = memberResult[0]?.values[0]?.[0] || 0;
    }

    if (memberCount === 0) {
      let usersResult = [];
      if (usePostgres) {
        const res = await pool.query('SELECT id, username FROM users');
        usersResult = res.rows;
      } else {
        const res = db.exec('SELECT id, username FROM users');
        if (res.length > 0) {
          usersResult = res[0].values.map(row => ({ id: row[0], username: row[1] }));
        }
      }

      for (const user of usersResult) {
        const role = user.username === 'admin' ? 'leader' : 'member';
        if (usePostgres) {
          await pool.query(
            'INSERT INTO board_members (board_id, user_id, role) VALUES (1, $1, $2) ON CONFLICT (board_id, user_id) DO NOTHING',
            [user.id, role]
          );
        } else {
          db.run('INSERT OR IGNORE INTO board_members (board_id, user_id, role) VALUES (1, ?, ?)', [user.id, role]);
        }
      }
      console.log('✅ Seeded board members for General board');
    }
    return;
  }

  if (usePostgres) {
    await pool.query(
      `INSERT INTO boards (name, description, report_time, ai_reports_enabled, status) VALUES ($1, $2, $3, $4, $5)`,
      ['General', 'Default project board', '23:30', 1, 'active']
    );
  } else {
    db.run(
      `INSERT INTO boards (name, description, report_time, ai_reports_enabled, status) VALUES (?, ?, ?, ?, ?)`,
      ['General', 'Default project board', '23:30', 1, 'active']
    );
  }

  let usersResult = [];
  if (usePostgres) {
    const res = await pool.query('SELECT id, username FROM users');
    usersResult = res.rows;
  } else {
    const res = db.exec('SELECT id, username FROM users');
    if (res.length > 0) {
      usersResult = res[0].values.map(row => ({ id: row[0], username: row[1] }));
    }
  }

  for (const user of usersResult) {
    const role = user.username === 'admin' ? 'leader' : 'member';
    if (usePostgres) {
      await pool.query('INSERT INTO board_members (board_id, user_id, role) VALUES (1, $1, $2) ON CONFLICT (board_id, user_id) DO NOTHING', [user.id, role]);
    } else {
      db.run('INSERT INTO board_members (board_id, user_id, role) VALUES (1, ?, ?)', [user.id, role]);
    }
  }

  console.log('✅ Seeded default "General" board with all members');
}

/**
 * Create notification helper
 */
async function createNotification(userId, type, title, message, data = {}) {
  await runSql(
    'INSERT INTO notifications (user_id, type, title, message, data) VALUES (?, ?, ?, ?, ?)',
    [userId, type, title, message, JSON.stringify(data)]
  );
}

/**
 * Create audit entry helper
 */
async function createAuditEntry(eventType, actorId, targetType, targetId, details, metadata = {}) {
  await runSql(
    'INSERT INTO audit_log (event_type, actor_id, target_type, target_id, details, metadata) VALUES (?, ?, ?, ?, ?, ?)',
    [eventType, actorId, targetType, targetId, details, JSON.stringify(metadata)]
  );
}

/**
 * Run a query and return all rows as an array of objects
 */
async function queryAll(sql, params = []) {
  if (usePostgres) {
    const translatedSql = translateQueryForPostgres(sql);
    const res = await pool.query(translatedSql, params);
    return res.rows;
  } else {
    const stmt = db.prepare(sql);
    if (params.length) stmt.bind(params);

    const rows = [];
    while (stmt.step()) {
      rows.push(stmt.getAsObject());
    }
    stmt.free();
    return rows;
  }
}

/**
 * Run a query and return the first row as an object, or null
 */
async function queryGet(sql, params = []) {
  const rows = await queryAll(sql, params);
  return rows.length > 0 ? rows[0] : null;
}

/**
 * Run an INSERT/UPDATE/DELETE and return { changes, lastInsertRowid }
 */
async function runSql(sql, params = []) {
  if (usePostgres) {
    const translatedSql = translateQueryForPostgres(sql);
    let finalSql = translatedSql;
    const isInsert = sql.trim().toLowerCase().startsWith('insert');
    if (isInsert && !translatedSql.toLowerCase().includes('returning') && !translatedSql.toLowerCase().includes('board_members')) {
      finalSql += ' RETURNING id';
    }
    
    const res = await pool.query(finalSql, params);
    const changes = res.rowCount;
    const lastInsertRowid = (isInsert && res.rows.length > 0) ? res.rows[0].id : null;
    return { changes, lastInsertRowid };
  } else {
    db.run(sql, params);
    const changesResult = db.exec('SELECT changes() as c');
    const lastIdResult = db.exec('SELECT last_insert_rowid() as id');
    const changes = changesResult[0]?.values[0]?.[0] || 0;
    const lastInsertRowid = lastIdResult[0]?.values[0]?.[0] || 0;
    saveDb(); // persist after every write
    return { changes, lastInsertRowid };
  }
}

module.exports = {
  dbReady, getDb, saveDb, hashPassword, verifyPassword,
  queryAll, queryGet, runSql,
  createNotification, createAuditEntry
};
