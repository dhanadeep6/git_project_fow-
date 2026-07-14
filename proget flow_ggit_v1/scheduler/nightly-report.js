const cron = require('node-cron');
const fs = require('fs');
const path = require('path');
const { queryAll, queryGet, runSql } = require('../db/init');
const { sendEmail } = require('../utils/mailer');

const REPORTS_DIR = path.join(__dirname, '..', 'reports');

// Ensure reports directory exists
if (!fs.existsSync(REPORTS_DIR)) {
  fs.mkdirSync(REPORTS_DIR, { recursive: true });
}

// Store active cron jobs so we can restart them
let activeJobs = [];

/**
 * Get the reports directory for a specific board
 */
function getBoardReportsDir(boardName) {
  const safeName = boardName.replace(/[^a-zA-Z0-9_\- ]/g, '').trim();
  const dir = path.join(REPORTS_DIR, safeName);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

/**
 * Collect today's activity logs for a board and send them to Ollama for analysis.
 * Smart generation: skips if already generated and no new logs, updates if new logs exist.
 */
async function generateReport(boardId = 1) {
  try {
    const board = await queryGet('SELECT * FROM boards WHERE id = ?', [boardId]);
    if (!board) {
      return { message: 'Board not found', logsCount: 0 };
    }

    // Skip if AI reports are disabled for this board
    if (board.ai_reports_enabled === 0) {
      console.log(`⏭️  AI reports disabled for board "${board.name}". Skipping.`);
      return { message: 'AI reports disabled for this board', logsCount: 0, skipped: true };
    }

    const boardReportsDir = getBoardReportsDir(board.name);

    // Build today's filename
    const today = new Date();
    const dateStr = today.getFullYear() + '-' +
      String(today.getMonth() + 1).padStart(2, '0') + '-' +
      String(today.getDate()).padStart(2, '0');
    const filename = `Report_${dateStr}.md`;
    const filePath = path.join(boardReportsDir, filename);

    // Get today's logs for this board
    const logs = await queryAll(`
      SELECT al.*, u.display_name as user_name
      FROM activity_logs al
      LEFT JOIN users u ON al.user_id = u.id
      WHERE date(al.timestamp) = date('now', 'localtime')
        AND al.board_id = ?
        AND al.action != 'report_generated'
      ORDER BY al.timestamp ASC
    `, [boardId]);

    if (logs.length === 0) {
      console.log(`📋 No activity logs for today on board "${board.name}". Skipping report.`);
      return { message: 'No logs to report', logsCount: 0 };
    }

    // Check if report already exists for today
    if (fs.existsSync(filePath)) {
      // Check if there are new logs since the report was last modified
      const fileStat = fs.statSync(filePath);
      const lastModified = fileStat.mtime;

      // Count logs that happened after the report was last generated
      const newLogs = await queryAll(`
        SELECT COUNT(*) as cnt
        FROM activity_logs al
        WHERE date(al.timestamp) = date('now', 'localtime')
          AND al.board_id = ?
          AND al.action != 'report_generated'
          AND al.timestamp > ?
      `, [boardId, lastModified.toISOString().replace('T', ' ').substring(0, 19)]);

      const newLogCount = newLogs[0]?.cnt || 0;

      if (newLogCount === 0) {
        console.log(`📋 Report for "${board.name}" already up-to-date. No new logs since last generation.`);
        return { message: 'Report already up-to-date', filename, logsCount: logs.length, skipped: true };
      }

      console.log(`🔄 Updating existing report for "${board.name}" with ${newLogCount} new logs...`);
    }

    // Format logs for the prompt
    const formattedLogs = logs.map((log, i) =>
      `${i + 1}. [${log.timestamp}] ${log.user_name || 'System'}: ${log.action} — ${log.details}`
    ).join('\n');

    const prompt = `You are a project management assistant. Analyze these activity logs from today for the project board "${board.name}" and provide a concise summary of today's progress, highlighting completed tasks, bottlenecks, and suggested priorities for tomorrow.

Here are today's activity logs:

${formattedLogs}

Please provide the summary in well-structured Markdown format with the following sections:
## Daily Summary
## Completed Tasks
## In Progress / Bottlenecks
## Suggested Priorities for Tomorrow`;

    const ollamaUrl = process.env.OLLAMA_URL || 'http://localhost:11434';
    const model = process.env.OLLAMA_MODEL || 'llama3';

    let reportContent;

    try {
      console.log(`🤖 Sending ${logs.length} logs to Ollama (${model}) for board "${board.name}"...`);

      const response = await fetch(`${ollamaUrl}/api/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: model,
          prompt: prompt,
          stream: false
        })
      });

      if (!response.ok) {
        throw new Error(`Ollama returned ${response.status}: ${response.statusText}`);
      }

      const data = await response.json();
      reportContent = data.response;
    } catch (err) {
      console.error(`⚠️  Ollama unavailable: ${err.message}`);
      console.log('📝 Generating fallback report from raw logs...');

      // Fallback: generate a raw-log report without AI
      reportContent = generateFallbackReport(logs);
    }

    // Fetch note contributors for active tasks on this board today (Requirement 10)
    const activeTasksToday = await queryAll(`
      SELECT DISTINCT t.id, t.title, u1.display_name as assigned_to_name, u4.display_name as secondary_assignee_name
      FROM tasks t
      LEFT JOIN users u1 ON t.assigned_to = u1.id
      LEFT JOIN users u4 ON t.secondary_assignee = u4.id
      WHERE t.board_id = ? AND (
        date(t.completed_at) = date('now', 'localtime') OR
        t.id IN (SELECT task_id FROM activity_logs WHERE board_id = ? AND date(timestamp) = date('now', 'localtime'))
      )
    `, [boardId, boardId]);

    let collaborationSummary = '';
    if (activeTasksToday.length > 0) {
      collaborationSummary = '\n\n## 🤝 Task Collaborations & Note Contributors\n\n| Task | Primary Assignee | Secondary Assignee | Note Contributors |\n|---|---|---|---|\n';
      for (const task of activeTasksToday) {
        const noteAuthors = await queryAll(`
          SELECT DISTINCT u.display_name 
          FROM task_notes tn
          JOIN users u ON tn.user_id = u.id
          WHERE tn.task_id = ? AND date(tn.created_at) = date('now', 'localtime')
        `, [task.id]);

        const primary = task.assigned_to_name || 'Unassigned';
        const secondary = task.secondary_assignee_name || 'None';
        const noteContributors = noteAuthors.map(a => a.display_name).join(', ') || '_No note updates today_';
        
        collaborationSummary += `| ${task.title} | ${primary} | ${secondary} | ${noteContributors} |\n`;
      }
    }

    // Build the final markdown file
    const fullReport = `# 📊 Daily Report — ${dateStr} | ${board.name}

> Generated at ${today.toLocaleTimeString()} | ${logs.length} activity log entries analyzed

---

${reportContent}

${collaborationSummary}

---

## Raw Activity Logs

| # | Time | User | Action | Details |
|---|------|------|--------|---------|
${logs.map((l, i) => `| ${i + 1} | ${(l.timestamp || '').split(' ')[1] || l.timestamp} | ${l.user_name || 'System'} | ${l.action} | ${l.details} |`).join('\n')}
`;

    fs.writeFileSync(filePath, fullReport, 'utf-8');

    // Log the report generation itself
    await runSql(
      `INSERT INTO activity_logs (board_id, task_id, user_id, action, details) VALUES (?, NULL, NULL, 'report_generated', ?)`,
      [boardId, `Daily report generated for "${board.name}": ${filename} (${logs.length} logs)`]
    );

    console.log(`✅ Report saved: ${filename} for board "${board.name}"`);
    
    // Send email notification to all members of the board
    const members = await queryAll(`
      SELECT u.display_name, u.username 
      FROM users u
      JOIN board_members bm ON u.id = bm.user_id
      WHERE bm.board_id = ?
    `, [boardId]);
    
    for (const member of members) {
      // Basic test email assuming username might be an email or we append a domain
      const emailTo = member.username.includes('@') ? member.username : `${member.username}@example.com`;
      await sendEmail(
        emailTo,
        `📊 Daily Report: ${board.name}`,
        `Daily report for ${board.name} has been generated.\n\n${reportContent}`,
        `<p>Daily report for <strong>${board.name}</strong> has been generated.</p><div>${(reportContent || '').replace(/\n/g, '<br/>')}</div>`
      );
    }

    return { message: 'Report generated', filename, logsCount: logs.length };
  } catch (err) {
    console.error(`❌ generateReport error:`, err);
    throw err;
  }
}

/**
 * Fallback report when Ollama is not available
 */
function generateFallbackReport(logs) {
  const created = logs.filter(l => l.action === 'task_created');
  const completed = logs.filter(l => l.action === 'status_changed' && (l.details || '').includes('Done'));
  const updated = logs.filter(l => l.action === 'task_updated');
  const deleted = logs.filter(l => l.action === 'task_deleted');

  return `## Daily Summary

Today there were **${logs.length}** total activities recorded.

- **${created.length}** new tasks created
- **${completed.length}** tasks completed
- **${updated.length}** tasks updated
- **${deleted.length}** tasks deleted

## Completed Tasks

${completed.length > 0 ? completed.map(l => `- ✅ ${l.details}`).join('\n') : '_No tasks were completed today._'}

## In Progress / Bottlenecks

${updated.length > 0 ? updated.map(l => `- 🔄 ${l.details}`).join('\n') : '_No updates recorded._'}

## Suggested Priorities for Tomorrow

> ⚠️ *This is a fallback report — Ollama was unavailable. Connect Ollama for AI-powered analysis.*

- Review any tasks still in progress
- Follow up on newly created tasks
- Check for blocked items
`;
}

/**
 * Start the cron schedulers — one per board based on each board's report_time
 */
async function startScheduler() {
  // Cancel any existing jobs
  activeJobs.forEach(job => job.stop());
  activeJobs = [];

  try {
    const boards = await queryAll('SELECT * FROM boards');

    boards.forEach(board => {
      const reportTime = board.report_time || '23:30';
      const [hours, minutes] = reportTime.split(':').map(Number);

      if (isNaN(hours) || isNaN(minutes)) {
        console.warn(`⚠️  Invalid report_time "${reportTime}" for board "${board.name}", skipping.`);
        return;
      }

      const cronExpr = `${minutes} ${hours} * * *`;
      const job = cron.schedule(cronExpr, async () => {
        console.log(`⏰ Nightly report job triggered for board "${board.name}" at ${reportTime}`);
        try {
          await generateReport(board.id);
        } catch (err) {
          console.error(`❌ Nightly report failed for "${board.name}":`, err.message);
        }
      });

      activeJobs.push(job);
      console.log(`🕐 Scheduled report for "${board.name}" at ${reportTime}`);
    });
  } catch (err) {
    console.error('❌ startScheduler error:', err);
  }
}

/**
 * Restart schedulers (called when boards are updated)
 */
async function restartScheduler() {
  console.log('🔄 Restarting schedulers...');
  await startScheduler();
}

module.exports = { generateReport, startScheduler, restartScheduler };
