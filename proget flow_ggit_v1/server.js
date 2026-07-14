require('dotenv').config();
const express = require('express');
const path = require('path');
const { dbReady, queryGet } = require('./db/init');
const { startScheduler } = require('./scheduler/nightly-report');
const { startReminderCron } = require('./scheduler/task-reminders');
const { startEodBackupCron } = require('./scheduler/eod-backups');
const helmet = require('helmet');
const compression = require('compression');

const app = express();
const PORT = process.env.PORT || 3000;

// ── Middleware ──────────────────────────────────────────────
app.use(helmet({
  contentSecurityPolicy: false, // Disabled to allow inline scripts/styles for this app's architecture
}));
app.use(compression());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Auth middleware — extracts user from session token
app.use(async (req, res, next) => {
  const token = req.headers.authorization?.replace('Bearer ', '');
  if (token) {
    try {
      const session = await queryGet(`
        SELECT s.*, u.id as uid, u.username, u.display_name, u.role
        FROM sessions s
        JOIN users u ON s.user_id = u.id
        WHERE s.id = ? AND s.expires_at > datetime('now', 'localtime')
      `, [token]);

      if (session) {
        req.user = {
          id: session.uid,
          username: session.username,
          display_name: session.display_name,
          role: session.role || 'member'
        };
      }
    } catch (err) {
      console.error('Session verification error:', err);
    }
  }
  next();
});

// ── Routes ─────────────────────────────────────────────────
app.use('/api/auth', require('./routes/auth'));
app.use('/api/boards', require('./routes/boards'));
app.use('/api/tasks', require('./routes/tasks'));
app.use('/api/notes', require('./routes/notes'));
app.use('/api/logs', require('./routes/logs'));
app.use('/api/reports', require('./routes/reports'));
app.use('/api/notifications', require('./routes/notifications'));
app.use('/api/audit', require('./routes/audit'));
app.use('/api/performance', require('./routes/performance'));
app.use('/api/calendar', require('./routes/calendar'));

// SPA fallback — serve index.html for unmatched routes
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// Global Error Handler for Production
app.use((err, req, res, next) => {
  console.error('🔥 Server Error:', err.stack);
  res.status(500).json({ 
    error: process.env.NODE_ENV === 'production' ? 'Internal Server Error' : err.message 
  });
});

// ── Start ──────────────────────────────────────────────────
async function start() {
  // Wait for database to be ready
  await dbReady;
  console.log('🗄️  Database initialized');

  // Start schedulers
  await startScheduler();
  startReminderCron();
  startEodBackupCron();

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`\n🚀 ProjectFlow running at http://localhost:${PORT}`);
    console.log(`📡 LAN access: http://<your-ip>:${PORT}`);
    console.log(`🗄️  Database: ${path.join(__dirname, 'db', 'data.db')}`);
    console.log(`📂 Reports:  ${path.join(__dirname, 'reports')}\n`);
  });
}

start().catch(err => {
  console.error('❌ Failed to start:', err);
  process.exit(1);
});
