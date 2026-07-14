const express = require('express');
const router = express.Router();
const fs = require('fs');
const path = require('path');
const { queryAll, queryGet, runSql } = require('../db/init');
const { generateReport } = require('../scheduler/nightly-report');

const REPORTS_DIR = path.join(__dirname, '..', 'reports');

router.use((req, res, next) => {
  if (!req.user) return res.status(401).json({ error: 'Not authenticated' });
  next();
});

// GET /api/reports/daily — structured daily report data
router.get('/daily', async (req, res) => {
  try {
    const { board_id, user_id, date } = req.query;
    const isAdmin = req.user.role === 'admin';
    const targetDate = date || new Date().toISOString().split('T')[0];
    let baseFilter = '';
    const params = [];
    if (board_id) { baseFilter += ' AND t.board_id = ?'; params.push(board_id); }
    if (user_id && isAdmin) { baseFilter += ' AND t.assigned_to = ?'; params.push(user_id); }
    if (!isAdmin) { baseFilter += ' AND t.board_id IN (SELECT board_id FROM board_members WHERE user_id = ?)'; params.push(req.user.id); }

    const completedParams = [...params, targetDate];
    const completed = await queryAll(`SELECT t.*, u.display_name as assigned_to_name, b.name as board_name FROM tasks t LEFT JOIN users u ON t.assigned_to = u.id LEFT JOIN boards b ON t.board_id = b.id WHERE t.status = 'done' AND date(t.completed_at) = date(?)${baseFilter} ORDER BY CASE t.priority WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END, t.due_date ASC`, completedParams);

    const inProgress = await queryAll(`SELECT t.*, u.display_name as assigned_to_name, b.name as board_name FROM tasks t LEFT JOIN users u ON t.assigned_to = u.id LEFT JOIN boards b ON t.board_id = b.id WHERE t.status = 'in_progress'${baseFilter} ORDER BY CASE t.priority WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END, t.due_date ASC`, params);

    const overdue = await queryAll(`SELECT t.*, u.display_name as assigned_to_name, b.name as board_name FROM tasks t LEFT JOIN users u ON t.assigned_to = u.id LEFT JOIN boards b ON t.board_id = b.id WHERE t.due_date < date('now', 'localtime') AND t.status != 'done'${baseFilter} ORDER BY CASE t.priority WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END, t.due_date ASC`, params);

    const blocked = []; // Tasks in_progress with no updates for 3+ days
    const upcoming = await queryAll(`SELECT t.*, u.display_name as assigned_to_name, b.name as board_name FROM tasks t LEFT JOIN users u ON t.assigned_to = u.id LEFT JOIN boards b ON t.board_id = b.id WHERE t.due_date BETWEEN date('now', 'localtime') AND date('now', 'localtime', '+1 day') AND t.status != 'done'${baseFilter} ORDER BY CASE t.priority WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END`, params);

    const totalAll = await queryGet(`SELECT COUNT(*) as count FROM tasks t WHERE 1=1${baseFilter}`, params);
    const completionRate = (totalAll?.count || 0) > 0 ? Math.round(completed.length / totalAll.count * 100) : 0;

    res.json({
      date: targetDate,
      summary: { completed_today: completed.length, total_overdue: overdue.length, total_blocked: blocked.length, total_in_progress: inProgress.length, completion_rate: completionRate },
      sections: { completed, in_progress: inProgress, blocked, overdue, upcoming }
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/reports — list all report files
router.get('/', async (req, res) => {
  try {
    const { board_id } = req.query;
    const isAdmin = req.user.role === 'admin';
    if (board_id && !isAdmin) {
      const access = await queryGet('SELECT 1 FROM board_members WHERE board_id = ? AND user_id = ?', [board_id, req.user.id]);
      if (!access) return res.status(403).json({ error: 'Access denied' });
    }
    let reportsPath = REPORTS_DIR;
    if (board_id) {
      const board = await queryGet('SELECT * FROM boards WHERE id = ?', [board_id]);
      if (board) { reportsPath = path.join(REPORTS_DIR, board.name.replace(/[^a-zA-Z0-9_\- ]/g, '').trim()); }
    }
    if (!fs.existsSync(reportsPath)) return res.json([]);
    const files = fs.readdirSync(reportsPath).filter(f => f.endsWith('.md')).sort().reverse().map(f => {
      const stat = fs.statSync(path.join(reportsPath, f));
      return { filename: f, date: f.replace('Report_', '').replace('.md', ''), size: stat.size, created: stat.birthtime, modified: stat.mtime };
    });
    res.json(files);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/reports/:filename
router.get('/:filename', async (req, res) => {
  try {
    if (req.params.filename === 'daily') return;
    const { board_id } = req.query;
    const isAdmin = req.user.role === 'admin';
    if (board_id && !isAdmin) {
      const access = await queryGet('SELECT 1 FROM board_members WHERE board_id = ? AND user_id = ?', [board_id, req.user.id]);
      if (!access) return res.status(403).json({ error: 'Access denied' });
    }
    let reportsPath = REPORTS_DIR;
    if (board_id) {
      const board = await queryGet('SELECT * FROM boards WHERE id = ?', [board_id]);
      if (board) { reportsPath = path.join(REPORTS_DIR, board.name.replace(/[^a-zA-Z0-9_\- ]/g, '').trim()); }
    }
    const filePath = path.join(reportsPath, req.params.filename);
    if (!fs.existsSync(filePath)) return res.status(404).json({ error: 'Report not found' });
    res.json({ filename: req.params.filename, content: fs.readFileSync(filePath, 'utf-8') });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/reports/generate
router.post('/generate', async (req, res) => {
  const targetBoardId = req.body.board_id || 1;
  const isAdmin = req.user.role === 'admin';
  if (!isAdmin) {
    try {
      const access = await queryGet('SELECT 1 FROM board_members WHERE board_id = ? AND user_id = ?', [targetBoardId, req.user.id]);
      if (!access) return res.status(403).json({ error: 'Access denied' });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  }
  try {
    res.json(await generateReport(targetBoardId));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/reports/monthly/list — List monthly reports
router.get('/monthly/list', async (req, res) => {
  try {
    const isAdmin = req.user.role === 'admin';
    let query = `
      SELECT mr.*, u.display_name as user_name, u.username, ur.display_name as reviewer_name
      FROM monthly_reports mr
      JOIN users u ON mr.user_id = u.id
      LEFT JOIN users ur ON mr.reviewed_by = ur.id
    `;
    const params = [];
    if (!isAdmin) {
      query += ' WHERE mr.user_id = ?';
      params.push(req.user.id);
    }
    query += ' ORDER BY mr.month DESC, u.display_name ASC';
    res.json(await queryAll(query, params));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/reports/monthly/generate — Generate monthly report
router.post('/monthly/generate', async (req, res) => {
  try {
    const { user_id, month, type, year, startDate, endDate } = req.body;
    if (!user_id) {
      return res.status(400).json({ error: 'user_id is required' });
    }

    const reportType = type || 'monthly';
    let startRange, endRange, periodLabel;

    if (reportType === 'monthly') {
      if (!month) return res.status(400).json({ error: 'month parameter is required for monthly reports' });
      startRange = `${month}-01 00:00:00`;
      endRange = `${month}-31 23:59:59`;
      periodLabel = month;
    } else if (reportType === 'yearly') {
      if (!year) return res.status(400).json({ error: 'year parameter is required for yearly reports' });
      const y = parseInt(year);
      startRange = `${y}-04-01 00:00:00`;
      endRange = `${y + 1}-03-31 23:59:59`;
      periodLabel = `FY ${y} - ${y + 1}`;
    } else if (reportType === 'custom') {
      if (!startDate || !endDate) return res.status(400).json({ error: 'startDate and endDate parameters are required for custom reports' });
      startRange = `${startDate} 00:00:00`;
      endRange = `${endDate} 23:59:59`;
      periodLabel = `${startDate} to ${endDate}`;
    } else {
      return res.status(400).json({ error: 'Invalid report type' });
    }

    const targetUserId = parseInt(user_id);
    const isAdmin = req.user.role === 'admin';
    if (!isAdmin && targetUserId !== req.user.id) {
      return res.status(403).json({ error: 'Access denied' });
    }

    const user = await queryGet('SELECT * FROM users WHERE id = ?', [targetUserId]);
    if (!user) return res.status(404).json({ error: 'User not found' });

    // Fetch tasks
    const completedTasks = await queryAll(`
      SELECT t.*, b.name as board_name, b.division, u1.display_name as assigned_to_name, u4.display_name as secondary_assignee_name
      FROM tasks t 
      JOIN boards b ON t.board_id = b.id 
      LEFT JOIN users u1 ON t.assigned_to = u1.id
      LEFT JOIN users u4 ON t.secondary_assignee = u4.id
      WHERE (t.assigned_to = ? OR t.secondary_assignee = ?) 
        AND t.status = 'done' 
        AND t.completed_at >= ? 
        AND t.completed_at <= ?
    `, [targetUserId, targetUserId, startRange, endRange]);

    // Fetch notes authored by user
    const notes = await queryAll(`
      SELECT n.*, t.title as task_title, b.name as board_name 
      FROM task_notes n 
      JOIN tasks t ON n.task_id = t.id 
      JOIN boards b ON t.board_id = b.id 
      WHERE n.user_id = ? 
        AND n.created_at >= ? 
        AND n.created_at <= ?
    `, [targetUserId, startRange, endRange]);

    // Format Markdown content
    let completedTasksMd = completedTasks.length > 0
      ? completedTasks.map((t, idx) => `| ${idx + 1} | ${t.title} | ${t.board_name} | ${t.division || 'None'} | ${t.priority} | ${t.completed_at.split(' ')[0]} |`).join('\n')
      : '| N/A | No tasks completed this period | - | - | - | - |';

    let notesMd = notes.length > 0
      ? notes.map((n, idx) => `| ${idx + 1} | ${n.task_title} | ${n.board_name} | ${n.content.replace(/\n/g, '<br>')} | ${n.created_at.split(' ')[0]} |`).join('\n')
      : '| N/A | No note updates this period | - | - | - |';

    // Check if other contributors updated task notes (Requirement 10)
    let taskContributorsMd = '';
    if (completedTasks.length > 0) {
      taskContributorsMd = `### 🤝 Task Note Contributors (Collaborators)\n\n| Task | Primary | Secondary | Note Contributors | \n|---|---|---|---|\n`;
      for (const t of completedTasks) {
        const noteUsers = await queryAll(`
          SELECT DISTINCT u.display_name 
          FROM task_notes tn
          JOIN users u ON tn.user_id = u.id
          WHERE tn.task_id = ? AND tn.user_id != ?
        `, [t.id, targetUserId]);
        
        const primaryName = t.assigned_to_name || 'Unassigned';
        const secondaryName = t.secondary_assignee_name || 'None';
        const notesContribs = noteUsers.map(nu => nu.display_name).join(', ') || '_No other contributors_';
        taskContributorsMd += `| ${t.title} | ${primaryName} | ${secondaryName} | ${notesContribs} |\n`;
      }
    }

    const todayStr = new Date().toISOString().split('T')[0];

    let aiPerformanceReview = '';
    const formattedTasks = completedTasks.map((t, i) => `${i+1}. ${t.title} [Project: ${t.board_name}, Div: ${t.division || 'N/A'}]`).join('\n');
    const formattedNotes = notes.map((n, i) => `${i+1}. Note on "${n.task_title}" in ${n.board_name}: "${n.content}"`).join('\n');

    if (formattedTasks || formattedNotes) {
      try {
        const ollamaUrl = process.env.OLLAMA_URL || 'http://localhost:11434';
        const model = process.env.OLLAMA_MODEL || 'llama3';
        const prompt = `You are a project management assistant. Analyze the performance of user "${user.display_name}" for the period "${periodLabel}".
Here is a list of their completed tasks:
${formattedTasks || 'None'}

Here is a list of note updates they contributed:
${formattedNotes || 'None'}

Please write a professional, constructive performance evaluation in Markdown format. Highlight their key achievements, focus areas, and collaboration. Use the following sections:
## Performance Review
## Key Achievements
## Areas of Excellence
## Recommendations for Growth`;

        console.log(`🤖 Requesting AI review for user ${user.display_name}...`);
        const aiResponse = await fetch(`${ollamaUrl}/api/generate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ model, prompt, stream: false })
        });
        if (aiResponse.ok) {
          const aiData = await aiResponse.json();
          aiPerformanceReview = aiData.response;
        }
      } catch (e) {
        console.warn('Ollama unavailable for report, using fallback review generation:', e.message);
      }
    }

    if (!aiPerformanceReview) {
      aiPerformanceReview = `## Performance Review
During the period ${periodLabel}, ${user.display_name} successfully delivered key deliverables, participating actively across project tasks.

## Key Achievements
- Completed **${completedTasks.length}** project tasks.
- Authored **${notes.length}** technical updates/notes.

## Recommendations for Growth
- Continue high level of task completions.
- Enhance note detail for asynchronous collaboration.`;
    }

    const reportContent = `# 📊 Performance Report — ${periodLabel}
**Employee**: ${user.display_name} (@${user.username})
**Role**: ${user.role}
**Generated**: ${todayStr}
**Period Type**: ${reportType.toUpperCase()}

---

${aiPerformanceReview}

---

## 🛠️ Completed Tasks

| # | Task Title | Project | Division | Priority | Completion Date |
|---|------------|---------|----------|----------|-----------------|
${completedTasksMd}

---

## 📝 Contributions via Notes

| # | Task | Project | Note Content | Date |
|---|------|---------|--------------|------|
${notesMd}

---

${taskContributorsMd}
`;

    // Check if a report already exists for this user and period
    const existingReport = await queryGet('SELECT id FROM monthly_reports WHERE user_id = ? AND month = ?', [targetUserId, periodLabel]);
    let reportId;
    if (existingReport) {
      await runSql('UPDATE monthly_reports SET content = ?, created_at = datetime(\'now\', \'localtime\') WHERE id = ?', [reportContent, existingReport.id]);
      reportId = existingReport.id;
    } else {
      const ins = await runSql('INSERT INTO monthly_reports (user_id, month, content, status) VALUES (?, ?, ?, ?)', [targetUserId, periodLabel, reportContent, 'pending']);
      reportId = ins.lastInsertRowid;
    }

    res.json({ success: true, reportId, message: 'Performance report successfully compiled!' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// PUT /api/reports/monthly/:id/review — Submit review comments & approve report
router.put('/monthly/:id/review', async (req, res) => {
  try {
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'Access denied' });
    const { id } = req.params;
    const { review_comments } = req.body;

    const report = await queryGet('SELECT * FROM monthly_reports WHERE id = ?', [id]);
    if (!report) return res.status(404).json({ error: 'Report not found' });

    await runSql(`
      UPDATE monthly_reports 
      SET status = 'reviewed', review_comments = ?, reviewed_by = ?, reviewed_at = datetime('now', 'localtime')
      WHERE id = ?
    `, [review_comments || '', req.user.id, id]);

    res.json({ success: true, message: 'Monthly report marked as reviewed!' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
