const express = require('express');
const router = express.Router();
const { queryAll, queryGet } = require('../db/init');

router.use((req, res, next) => {
  if (!req.user) return res.status(401).json({ error: 'Not authenticated' });
  if (req.user.role !== 'admin') return res.status(403).json({ error: 'Admin access required' });
  next();
});

// GET /api/performance/summary
router.get('/summary', async (req, res) => {
  try {
    const { user_ids, from_date, to_date } = req.query;
    const userIdList = user_ids ? user_ids.split(',').map(Number) : [];
    let userFilter = '';
    const params = [];
    if (userIdList.length > 0) {
      userFilter = ` AND t.assigned_to IN (${userIdList.map(() => '?').join(',')})`;
      params.push(...userIdList);
    }
    const dateFilter = (from_date && to_date) ? ' AND date(t.created_at) >= date(?) AND date(t.created_at) <= date(?)' : '';
    if (from_date && to_date) { params.push(from_date, to_date); }
    const completedDateFilter = (from_date && to_date) ? ' AND date(t.completed_at) >= date(?) AND date(t.completed_at) <= date(?)' : '';
    const p2 = [...params]; // clone for completed queries
    if (from_date && to_date) p2.push(from_date, to_date);

    const totalAssigned = await queryGet(`SELECT COUNT(*) as count FROM tasks t WHERE 1=1${userFilter}${dateFilter}`, params);
    const paramsCompleted = userIdList.length > 0 ? [...userIdList] : [];
    if (from_date && to_date) paramsCompleted.push(from_date, to_date);
    const totalCompleted = await queryGet(`SELECT COUNT(*) as count FROM tasks t WHERE t.status = 'done'${userFilter}${completedDateFilter}`, paramsCompleted);
    const totalIncomplete = await queryGet(`SELECT COUNT(*) as count FROM tasks t WHERE t.status != 'done'${userFilter}${dateFilter}`, params);

    // Average completion time (days)
    const avgTime = await queryGet(`SELECT AVG(JULIANDAY(t.completed_at) - JULIANDAY(t.created_at)) as avg_days FROM tasks t WHERE t.status = 'done' AND t.completed_at IS NOT NULL${userFilter}${completedDateFilter}`, paramsCompleted);

    // On-time delivery rate
    const onTimeParams = userIdList.length > 0 ? [...userIdList] : [];
    if (from_date && to_date) onTimeParams.push(from_date, to_date);
    const onTime = await queryGet(`SELECT COUNT(*) as count FROM tasks t WHERE t.status = 'done' AND t.due_date IS NOT NULL AND date(t.completed_at) <= date(t.due_date)${userFilter}${completedDateFilter}`, onTimeParams);
    const withDueDate = await queryGet(`SELECT COUNT(*) as count FROM tasks t WHERE t.status = 'done' AND t.due_date IS NOT NULL${userFilter}${completedDateFilter}`, onTimeParams);
    const onTimeRate = (withDueDate?.count || 0) > 0 ? Math.round((onTime?.count || 0) / withDueDate.count * 100) : 100;

    // Priority breakdown
    const priorityBreakdown = await queryAll(`SELECT t.priority, COUNT(*) as count FROM tasks t WHERE t.status = 'done'${userFilter}${completedDateFilter} GROUP BY t.priority`, paramsCompleted);

    // Most active board
    const mostActiveBoard = await queryGet(`SELECT b.name, COUNT(*) as count FROM tasks t JOIN boards b ON t.board_id = b.id WHERE t.status = 'done'${userFilter}${completedDateFilter} GROUP BY t.board_id ORDER BY count DESC LIMIT 1`, paramsCompleted);

    // Streak (consecutive days with completions)
    const completionDays = await queryAll(`SELECT DISTINCT date(t.completed_at) as d FROM tasks t WHERE t.status = 'done' AND t.completed_at IS NOT NULL${userFilter}${completedDateFilter} ORDER BY d DESC`, paramsCompleted);
    let streak = 0;
    if (completionDays.length > 0) {
      streak = 1;
      for (let i = 1; i < completionDays.length; i++) {
        const prev = new Date(completionDays[i-1].d);
        const curr = new Date(completionDays[i].d);
        const diffDays = (prev - curr) / 86400000;
        if (diffDays === 1) streak++;
        else break;
      }
    }

    res.json({
      total_assigned: totalAssigned?.count || 0,
      total_completed: totalCompleted?.count || 0,
      total_incomplete: totalIncomplete?.count || 0,
      avg_completion_days: avgTime?.avg_days ? Math.round(avgTime.avg_days * 10) / 10 : 0,
      on_time_rate: onTimeRate,
      priority_breakdown: priorityBreakdown,
      most_active_board: mostActiveBoard?.name || 'N/A',
      streak_days: streak
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/performance/user/:id
router.get('/user/:id', async (req, res) => {
  try {
    const userId = req.params.id;
    const { from_date, to_date } = req.query;
    const user = await queryGet('SELECT id, username, display_name, role FROM users WHERE id = ?', [userId]);
    if (!user) return res.status(404).json({ error: 'User not found' });

    let dateFilter = '';
    const params = [userId];
    if (from_date && to_date) { dateFilter = ' AND date(t.completed_at) >= date(?) AND date(t.completed_at) <= date(?)'; params.push(from_date, to_date); }

    const tasks = await queryAll(`SELECT t.*, b.name as board_name, u3.display_name as verified_by_name FROM tasks t LEFT JOIN boards b ON t.board_id = b.id LEFT JOIN users u3 ON t.verified_by = u3.id WHERE t.assigned_to = ? AND t.status = 'done'${dateFilter} ORDER BY CASE t.priority WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END, t.completed_at DESC`, params);

    // Score card
    const totalCompleted = tasks.length;
    const withDueDate = tasks.filter(t => t.due_date);
    const onTime = withDueDate.filter(t => t.completed_at && t.due_date && new Date(t.completed_at) <= new Date(t.due_date + 'T23:59:59'));
    const onTimeRate = withDueDate.length > 0 ? Math.round(onTime.length / withDueDate.length * 100) : 100;
    const avgTurnaround = tasks.filter(t => t.completed_at).reduce((sum, t) => sum + (new Date(t.completed_at) - new Date(t.created_at)) / 86400000, 0) / (totalCompleted || 1);

    // Most productive day of week
    const dayCount = {};
    tasks.forEach(t => {
      if (t.completed_at) {
        const day = new Date(t.completed_at).toLocaleDateString('en-US', { weekday: 'long' });
        dayCount[day] = (dayCount[day] || 0) + 1;
      }
    });
    const mostProductiveDay = Object.entries(dayCount).sort((a, b) => b[1] - a[1])[0]?.[0] || 'N/A';

    // Top board
    const boardCount = {};
    tasks.forEach(t => { boardCount[t.board_name || 'Unknown'] = (boardCount[t.board_name || 'Unknown'] || 0) + 1; });
    const topBoard = Object.entries(boardCount).sort((a, b) => b[1] - a[1])[0]?.[0] || 'N/A';

    res.json({
      user,
      score_card: { tasks_completed: totalCompleted, on_time_rate: onTimeRate, avg_turnaround_days: Math.round(avgTurnaround * 10) / 10, most_productive_day: mostProductiveDay, top_board: topBoard },
      tasks: tasks.map(t => ({
        ...t,
        time_to_complete_days: t.completed_at ? Math.round((new Date(t.completed_at) - new Date(t.created_at)) / 86400000 * 10) / 10 : null
      }))
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/performance/high-impact
router.get('/high-impact', async (req, res) => {
  try {
    const { from_date, to_date, limit } = req.query;
    let dateFilter = '';
    const params = [];
    if (from_date && to_date) { dateFilter = " AND date(t.completed_at) >= date(?) AND date(t.completed_at) <= date(?)"; params.push(from_date, to_date); }
    params.push(parseInt(limit) || 20);
    const tasks = await queryAll(`SELECT t.*, u1.display_name as assigned_to_name, u3.display_name as verified_by_name, b.name as board_name FROM tasks t LEFT JOIN users u1 ON t.assigned_to = u1.id LEFT JOIN users u3 ON t.verified_by = u3.id LEFT JOIN boards b ON t.board_id = b.id WHERE t.status = 'done'${dateFilter} ORDER BY CASE t.priority WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END, t.business_value DESC, t.completed_at DESC LIMIT ?`, params);
    res.json(tasks.map(t => ({
      ...t,
      time_to_complete_days: t.completed_at ? Math.round((new Date(t.completed_at) - new Date(t.created_at)) / 86400000 * 10) / 10 : null
    })));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/performance/timeline
router.get('/timeline', async (req, res) => {
  try {
    const { status, owner, from_date, to_date } = req.query;
    let query = `SELECT b.*, u.display_name as owner_name,
      (SELECT COUNT(*) FROM tasks t WHERE t.board_id = b.id) as total_tasks,
      (SELECT COUNT(*) FROM tasks t WHERE t.board_id = b.id AND t.status = 'done') as completed_tasks,
      (SELECT MIN(t.created_at) FROM tasks t WHERE t.board_id = b.id) as actual_start,
      (SELECT MAX(t.completed_at) FROM tasks t WHERE t.board_id = b.id AND t.status = 'done') as actual_end
      FROM boards b LEFT JOIN users u ON b.created_by = u.id WHERE b.status = 'active'`;
    const params = [];
    if (owner) { query += ' AND b.created_by = ?'; params.push(owner); }
    query += ' ORDER BY b.created_at ASC';
    const boards = await queryAll(query, params);

    res.json(boards.map(b => {
      const completionPct = b.total_tasks > 0 ? Math.round(b.completed_tasks / b.total_tasks * 100) : 0;
      let timelineStatus = 'not_started';
      if (b.total_tasks === 0) timelineStatus = 'not_started';
      else if (b.completed_tasks === b.total_tasks) {
        if (b.planned_end_date && b.actual_end) {
          timelineStatus = new Date(b.actual_end) <= new Date(b.planned_end_date + 'T23:59:59') ? (new Date(b.actual_end) < new Date(b.planned_end_date) ? 'completed_early' : 'completed_on_time') : 'completed_late';
        } else timelineStatus = 'completed_on_time';
      } else {
        if (b.planned_end_date && new Date() > new Date(b.planned_end_date + 'T23:59:59')) timelineStatus = 'overdue';
        else timelineStatus = 'in_progress';
      }
      let delayDays = null;
      if (b.planned_end_date && b.actual_end) {
        delayDays = Math.round((new Date(b.actual_end) - new Date(b.planned_end_date)) / 86400000);
      } else if (b.planned_end_date && timelineStatus === 'overdue') {
        delayDays = Math.round((new Date() - new Date(b.planned_end_date)) / 86400000);
      }
      return { ...b, completion_pct: completionPct, timeline_status: timelineStatus, delay_days: delayDays };
    }));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/performance/generate-report
router.post('/generate-report', async (req, res) => {
  try {
    const { from_date, to_date, user_ids } = req.body;
    let queryParams = [];
    let dateFilter = '';
    
    if (from_date && to_date) {
      dateFilter = " AND date(t.completed_at) >= date(?) AND date(t.completed_at) <= date(?)";
      queryParams.push(from_date, to_date);
    }
    
    let userFilter = '';
    if (user_ids) {
      const ids = user_ids.split(',').map(id => parseInt(id)).filter(id => !isNaN(id));
      if (ids.length > 0) {
        userFilter = ` AND t.assigned_to IN (${ids.join(',')})`;
      }
    }
    
    const tasks = await queryAll(`SELECT t.*, u.display_name as assigned_to_name FROM tasks t LEFT JOIN users u ON t.assigned_to = u.id WHERE t.status = 'done'${dateFilter}${userFilter} ORDER BY t.completed_at DESC LIMIT 100`, queryParams);
    
    let reportContent = '';
    const ollamaUrl = process.env.OLLAMA_URL || 'http://localhost:11434';
    const model = process.env.OLLAMA_MODEL || 'mistral';
    
    if (tasks.length === 0) {
      reportContent = 'No completed tasks found for the selected period and users.';
    } else {
      const prompt = `You are a professional Project Manager for TTDI IT Department.
Write a concise, executive performance summary based on the following completed tasks.
Format using clean Markdown with bold text and bullet points. Focus on key achievements.
Tasks:
${tasks.map(t => `- [${t.priority.toUpperCase()}] ${t.title} (by ${t.assigned_to_name || 'Unassigned'})`).join('\n')}`;

      try {
        const response = await fetch(`${ollamaUrl}/api/generate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ model, prompt, stream: false })
        });
        if (!response.ok) throw new Error('Ollama failed');
        const data = await response.json();
        reportContent = data.response;
      } catch (err) {
        reportContent = '### Performance Summary\n\n*(AI Generation Unavailable)*\n\n' + tasks.map(t => `- **${t.title}** completed by ${t.assigned_to_name || 'Unassigned'} [${t.priority}]`).join('\n');
      }
    }
    
    const markdown = `# 📈 TTDI Performance Analysis\n\n**Period:** ${from_date || 'All Time'} to ${to_date || 'Now'}\n\n${reportContent}`;
    
    res.json({ markdown });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

module.exports = router;
